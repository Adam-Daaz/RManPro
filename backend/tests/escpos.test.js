"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

const { CMD, buildEscPos, renderText, padRow } = require("../../print-agent/escpos");
const { createTransport, parseStations } = require("../../print-agent/transport");

const kitchenJob = {
  id: "job-1",
  type: "kitchen_ticket",
  station: "kitchen",
  payload: {
    restaurant_name: "مطعم الأصالة",
    order_number: "A-1042",
    table_number: 7,
    created_at: "2026-12-06 12:00",
    items: [
      { name: "Mixed Grill", qty: 2, unit_price: 65, notes: "no onion" },
      { name: "Beef Kebab", qty: 1, unit_price: 45, modifiers: [{ name: "extra spicy" }] },
    ],
    notes: "serve together",
  },
};

const receiptJob = {
  id: "job-2",
  type: "receipt",
  station: "cashier",
  payload: {
    order_number: "A-1042",
    subtotal: 175,
    discount_total: 0,
    tax_amount: 26.25,
    grand_total: 201.25,
    payment_method: "cash",
    items: [{ name: "Mixed Grill", qty: 2, unit_price: 65, line_total: 130 }],
  },
};

describe("escpos rendering", () => {
  it("renders a kitchen ticket with quantities and notes but no prices", () => {
    const text = renderText(kitchenJob);
    expect(text).toContain("KITCHEN");
    expect(text).toContain("order: A-1042");
    expect(text).toContain("2 x Mixed Grill");
    expect(text).toContain("* no onion");
    expect(text).toContain("+ extra spicy");
    expect(text).toContain("notes: serve together");
    expect(text).not.toContain("TOTAL");
  });

  it("renders a receipt with totals", () => {
    const text = renderText(receiptJob);
    expect(text).toContain("RECEIPT");
    expect(text).toContain(padRow("TOTAL", "201.25"));
    expect(text).toContain(padRow("tax", "26.25"));
    expect(text).toContain("paid by");
  });

  it("builds an ESC/POS stream with init, the order and a cut", () => {
    const buffer = buildEscPos(kitchenJob);
    const bytes = buffer.toString("utf8");
    expect(bytes.startsWith(CMD.init)).toBe(true);
    expect(bytes).toContain("A-1042");
    expect(bytes.endsWith(CMD.cut)).toBe(true);
    // Kitchen tickets beep so the line cook notices; receipts do not.
    expect(bytes).toContain(CMD.beep);
    expect(buildEscPos(receiptJob).toString("utf8")).not.toContain(CMD.beep);
  });

  it("prints the Z report with the drawer figures that explain the difference", () => {
    const text = renderText({
      type: "shift_report",
      payload: {
        staff_name: "سارة",
        opening_cash: 500,
        cash_sales: 320.5,
        cash_refunds: 40,
        paid_out: 65,
        cash_drops: 200,
        expected_cash: 515.5,
        counted_cash: 510,
        difference: -5.5,
      },
    });
    expect(text).toContain("SHIFT REPORT");
    expect(text).toContain(padRow("opening", "500.00"));
    expect(text).toContain(padRow("cash sales", "320.50"));
    expect(text).toContain(padRow("cash refunds", "40.00"));
    expect(text).toContain(padRow("paid out", "65.00"));
    expect(text).toContain(padRow("cash drop", "200.00"));
    expect(text).toContain(padRow("expected", "515.50"));
    expect(text).toContain(padRow("counted", "510.00"));
    expect(text).toContain(padRow("difference", "-5.50"));
  });

  it("hides expected cash and difference on a blind shift report", () => {
    const text = renderText({
      type: "shift_report",
      payload: {
        staff_name: "سارة",
        opening_cash: 500,
        paid_out: 20,
        blind: true,
      },
    });
    expect(text).toContain(padRow("opening", "500.00"));
    expect(text).toContain(padRow("paid out", "20.00"));
    expect(text).toContain("blind count");
    expect(text).not.toMatch(/^expected\s/m);
    expect(text).not.toContain("counted");
    expect(text).not.toMatch(/^difference\s/m);
    expect(text).not.toContain("cash sales");
  });

  it("keeps rows within the paper width", () => {
    expect(padRow("subtotal", "12.00")).toHaveLength(42);
    expect(padRow("x".repeat(50), "1.00").length).toBeGreaterThan(42);
  });
});

describe("print transports", () => {
  it("parses station routing", () => {
    const stations = parseStations("kitchen=10.0.0.5:9100, bar=10.0.0.6");
    expect(stations.get("kitchen")).toEqual({ host: "10.0.0.5", port: 9100 });
    expect(stations.get("bar")).toEqual({ host: "10.0.0.6", port: 9100 });
    expect(parseStations("").size).toBe(0);
  });

  it("parses USB and Bluetooth device paths alongside network printers", () => {
    const stations = parseStations(
      "kitchen=/dev/usb/lp0, bar=/dev/rfcomm0, cashier=10.0.0.7:9100"
    );
    expect(stations.get("kitchen")).toEqual({ device: "/dev/usb/lp0" });
    expect(stations.get("bar")).toEqual({ device: "/dev/rfcomm0" });
    expect(stations.get("cashier")).toEqual({ host: "10.0.0.7", port: 9100 });
  });

  it("writes raw bytes to a USB or Bluetooth device node", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rman-print-device-"));
    const device = path.join(dir, "lp0");
    await fs.writeFile(device, "");
    try {
      const buffer = buildEscPos(kitchenJob);
      for (const mode of ["usb", "bluetooth"]) {
        const transport = createTransport({
          mode,
          stations: new Map([["kitchen", { device }]]),
        });
        const result = await transport.print(kitchenJob, buffer, renderText(kitchenJob));
        expect(result).toMatchObject({ transport: mode, device, bytes: buffer.length });
        expect((await fs.readFile(device)).equals(buffer)).toBe(true);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("fails when the device cannot be opened or the station is not one", async () => {
    const missing = createTransport({
      mode: "usb",
      stations: new Map([["kitchen", { device: "/nonexistent/rman-lp0" }]]),
    });
    await expect(missing.print(kitchenJob, Buffer.from("x"), "x")).rejects.toThrow(
      /print_device_unavailable:\/nonexistent\/rman-lp0/
    );

    const wrongMode = createTransport({
      mode: "bluetooth",
      stations: new Map([["kitchen", { host: "10.0.0.5", port: 9100 }]]),
    });
    await expect(wrongMode.print(kitchenJob, Buffer.from("x"), "x")).rejects.toThrow(
      /print_station_not_a_device:kitchen/
    );
  });

  it("writes the exact bytes to a file and reports where", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rman-print-"));
    try {
      const transport = createTransport({ mode: "file", dir });
      const buffer = buildEscPos(receiptJob);
      const result = await transport.print(receiptJob, buffer, renderText(receiptJob));

      expect(result.path).toBe(path.join(dir, "job-2.bin"));
      const written = await fs.readFile(result.path);
      expect(written.equals(buffer)).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("sends the bytes to a network printer and waits for the socket", async () => {
    const received = [];
    const server = net.createServer((socket) => {
      socket.on("data", (chunk) => received.push(chunk));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();

    try {
      const stations = new Map([["kitchen", { host: "127.0.0.1", port }]]);
      const transport = createTransport({ mode: "tcp", stations });
      const buffer = buildEscPos(kitchenJob);
      const result = await transport.print(kitchenJob, buffer, renderText(kitchenJob));

      expect(result.bytes).toBe(buffer.length);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(Buffer.concat(received).equals(buffer)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("fails loudly when a station has no printer instead of faking success", async () => {
    const transport = createTransport({ mode: "tcp", stations: new Map() });
    await expect(
      transport.print({ ...kitchenJob, station: "bar" }, Buffer.from("x"), "x")
    ).rejects.toThrow(/printer_not_configured:bar/);
  });

  it("keeps simulation opt-in and still fails sometimes", async () => {
    const always = createTransport({ mode: "simulate", random: () => 0.9 });
    await expect(always.print(kitchenJob, Buffer.from("x"), "x")).resolves.toMatchObject({
      transport: "simulate",
    });

    const never = createTransport({ mode: "simulate", random: () => 0 });
    await expect(never.print(kitchenJob, Buffer.from("x"), "x")).rejects.toThrow(
      /simulated_print_failure/
    );
  });

  it("fails clearly in production when no transport is configured", async () => {
    const savedTransport = process.env.PRINT_TRANSPORT;
    const savedNodeEnv = process.env.NODE_ENV;
    delete process.env.PRINT_TRANSPORT;
    process.env.NODE_ENV = "production";
    try {
      // No console fallback: a job must never be marked printed without a printer.
      const transport = createTransport();
      expect(transport.mode).toBe("unconfigured");
      await expect(
        transport.print(kitchenJob, buildEscPos(kitchenJob), renderText(kitchenJob))
      ).rejects.toThrow(/print_transport_unconfigured/);
    } finally {
      process.env.NODE_ENV = savedNodeEnv;
      if (savedTransport === undefined) delete process.env.PRINT_TRANSPORT;
      else process.env.PRINT_TRANSPORT = savedTransport;
    }
  });

  it("keeps console as the development default", () => {
    const savedTransport = process.env.PRINT_TRANSPORT;
    delete process.env.PRINT_TRANSPORT;
    try {
      expect(createTransport().mode).toBe("console");
    } finally {
      if (savedTransport !== undefined) process.env.PRINT_TRANSPORT = savedTransport;
    }
  });

  it("rejects an unknown transport", async () => {
    const transport = createTransport({ mode: "carrier-pigeon" });
    await expect(transport.print(kitchenJob, Buffer.from("x"), "x")).rejects.toThrow(
      /unknown_print_transport/
    );
  });
});
