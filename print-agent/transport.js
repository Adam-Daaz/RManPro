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

/** "kitchen=10.0.0.5:9100,bar=10.0.0.6" -> Map(station -> {host, port}) */
function parseStations(value) {
  const stations = new Map();
  for (const entry of String(value || "").split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [name, address] = trimmed.split("=");
    if (!name || !address) continue;
    const [host, port] = address.split(":");
    stations.set(name.trim(), { host: host.trim(), port: Number(port || 9100) });
  }
  return stations;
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
 * @param {"console"|"file"|"tcp"|"simulate"} [options.mode]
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
        const station = job.station ? stations.get(job.station) : null;
        if (!station) {
          throw new Error(`printer_not_configured:${job.station || "unknown"}`);
        }
        const result = await sendOverTcp(buffer, station, { timeoutMs: options.timeoutMs });
        return { transport: "tcp", ...result };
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

module.exports = { createTransport, resolveMode, parseStations, sendOverTcp, CONNECT_TIMEOUT_MS };
