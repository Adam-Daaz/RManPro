"use strict";

/**
 * Transport layer for the print agent: how bytes reach the printer.
 *
 * Modes (`PRINT_TRANSPORT`):
 *   unconfigured — the production default when nothing was configured. Every
 *              job fails with `print_transport_unconfigured`, so a missing
 *              printer is visible instead of a fake "printed".
 *   console  — development default; prints the rendered text and reports
 *              success. Useful on a workstation with no hardware.
 *   file     — writes the raw ESC/POS bytes to `PRINT_DIR/<job>.bin`, chunked
 *              and awaited. Good for spoolers, tests, and diagnostics.
 *   tcp      — sends bytes to a network printer (usually port 9100) taken from
 *              `PRINT_STATIONS`, e.g. "kitchen=192.168.1.50:9100,bar=...".
 *   usb      — writes raw bytes to the character device the OS exposes for a
 *              USB printer, e.g. "kitchen=/dev/usb/lp0". Linux only in practice.
 *   bluetooth — same raw write to a Bluetooth SPP device the OS bound, e.g.
 *              "kitchen=/dev/rfcomm0" (macOS: /dev/tty.Printer-SPP). Pairing
 *              and `rfcomm bind` happen at the OS level, not in this agent.
 *   simulate — the old behaviour (random success). Only when asked for; it must
 *              never be the default, because a fake "printed" hides a dead
 *              printer from the cashier.
 *
 * A transport resolves only after the bytes were accepted. The worker marks a
 * job `printed` on resolution and `failed` on rejection — never before.
 */

const fs = require("node:fs/promises");
const path = require("node:path");
const net = require("node:net");

const CONNECT_TIMEOUT_MS = Number(process.env.PRINT_TIMEOUT_MS || 5000);

/** A filesystem path (device node), not a host:port pair. */
function isDevicePath(address) {
  return address.startsWith("/") || /^[A-Za-z]:[\\/]/.test(address);
}

/**
 * "kitchen=10.0.0.5:9100,bar=10.0.0.6,cashier=/dev/usb/lp0" ->
 * Map(station -> {host, port}) or Map(station -> {device}).
 */
function parseStations(value) {
  const stations = new Map();
  for (const entry of String(value || "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [name, address] = trimmed.split("=");
    if (!name || !address) continue;
    const target = address.trim();
    if (isDevicePath(target)) {
      stations.set(name.trim(), { device: target });
      continue;
    }
    const [host, port] = target.split(":");
    stations.set(name.trim(), { host: host.trim(), port: Number(port || 9100) });
  }
  return stations;
}

/**
 * Raw write to a printer device node (USB or a bound Bluetooth SPP channel).
 * Character devices reject O_TRUNC, so open write-only without it; a write
 * resolves only once the kernel/driver accepted the bytes.
 */
async function writeToDevice(buffer, device, { chunkSize = 4096 } = {}) {
  let handle;
  try {
    handle = await fs.open(device, fs.constants.O_WRONLY);
  } catch (err) {
    throw new Error(`print_device_unavailable:${device}:${err.code || err.message}`);
  }
  try {
    for (let offset = 0; offset < buffer.length; offset += chunkSize) {
      await handle.write(buffer.subarray(offset, offset + chunkSize));
    }
    // Not every character device supports fsync; the write itself already landed.
    await handle.sync().catch((err) => {
      if (err.code !== "EINVAL" && err.code !== "ENOTSUP") throw err;
    });
  } finally {
    await handle.close();
  }
  return { device, bytes: buffer.length };
}

function sendOverTcp(buffer, { host, port }, { timeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port }, () => {
      socket.write(buffer, (err) => {
        if (err) {
          socket.destroy();
          reject(err);
          return;
        }
        // Half-close so the printer flushes what it has.
        socket.end(() => resolve({ bytes: buffer.length, host, port }));
      });
    });

    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error(`printer timeout after ${timeoutMs}ms (${host}:${port})`));
    });

    socket.on("error", (err) => reject(err));
  });
}

/**
 * @param {object} options
 * @param {"console"|"file"|"tcp"|"usb"|"bluetooth"|"simulate"} [options.mode]
 * @param {Map<string, {host:string, port:number}>} [options.stations]
 * @param {string} [options.dir] file-mode directory
 * @param {() => number} [options.random] injectable for tests
 */
/**
 * Resolve the transport mode. In production an unconfigured agent fails loudly:
 * claiming `printed` without a printer would tell the cashier a ticket exists
 * when nobody ever saw it.
 */
function resolveMode(explicitMode) {
  if (explicitMode) return explicitMode;
  if (process.env.PRINT_TRANSPORT) return process.env.PRINT_TRANSPORT;
  return process.env.NODE_ENV === "production" ? "unconfigured" : "console";
}

/**
 * Which configured printer a job goes to. A job from a production unit carries
 * its own printer_key (e.g. "kitchen-hot"); without one, or when that key is not
 * configured on this agent, it falls back to the station kind, so a unit added in
 * the admin screen still prints on the kitchen/bar printer until its own is wired.
 */
function resolvePrinter(stations, job) {
  if (job.printer_key && stations.has(job.printer_key)) return stations.get(job.printer_key);
  return job.station ? stations.get(job.station) : null;
}

function createTransport(options = {}) {
  const mode = resolveMode(options.mode);
  const stations = options.stations || parseStations(process.env.PRINT_STATIONS);
  const dir = options.dir || process.env.PRINT_DIR || path.join(process.cwd(), "print-out");
  const random = options.random || Math.random;

  async function print(job, buffer, text) {
    switch (mode) {
      case "unconfigured": {
        throw new Error(
          "print_transport_unconfigured: set PRINT_TRANSPORT (file or tcp) and PRINT_STATIONS in production"
        );
      }
      case "console": {
        process.stdout.write(`${text}\n`);
        return { transport: "console", bytes: buffer.length };
      }
      case "file": {
        await fs.mkdir(dir, { recursive: true });
        const target = path.join(dir, `${job.id}.bin`);
        const handle = await fs.open(target, "w");
        try {
          // Write in slices and await each one: a full disk must reject instead
          // of silently truncating the ticket.
          for (let offset = 0; offset < buffer.length; offset += 4096) {
            await handle.write(buffer.subarray(offset, offset + 4096));
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
        return { transport: "file", path: target, bytes: buffer.length };
      }
      case "tcp": {
        const station = resolvePrinter(stations, job);
        if (!station) {
          throw new Error(`printer_not_configured:${job.station || "unknown"}`);
        }
        const result = await sendOverTcp(buffer, station, { timeoutMs: options.timeoutMs });
        return { transport: "tcp", ...result };
      }
      case "usb":
      case "bluetooth": {
        const station = resolvePrinter(stations, job);
        if (!station?.device) {
          throw new Error(
            station?.host
              ? `print_station_not_a_device:${job.station} (use PRINT_TRANSPORT=tcp for ${station.host}:${station.port})`
              : `printer_not_configured:${job.station || "unknown"}`
          );
        }
        const result = await writeToDevice(buffer, station.device);
        return { transport: mode, ...result };
      }
      case "simulate": {
        // Explicit demo mode only: keep the old 30% failure so retry paths are
        // exercised, but never claim this is a real printer.
        if (random() < 0.3) throw new Error("simulated_print_failure");
        return { transport: "simulate", bytes: buffer.length };
      }
      default:
        throw new Error(`unknown_print_transport:${mode}`);
    }
  }

  return { mode, stations, dir, print };
}

module.exports = {
  createTransport,
  resolveMode,
  parseStations,
  sendOverTcp,
  writeToDevice,
  isDevicePath,
  CONNECT_TIMEOUT_MS,
};
