# RMan Print Agent

Local worker that turns `print_jobs` rows into ESC/POS output on a real printer.
It runs outside the API container, on the cashier/kitchen machine that can reach
the printer.

## Install and run

```bash
cd print-agent
npm install
DATABASE_URL=postgres://... NODE_ENV=production \
  PRINT_TRANSPORT=tcp \
  PRINT_STATIONS="kitchen=10.0.0.50:9100,bar=10.0.0.51:9100" \
  npm start
```

## Transports (`PRINT_TRANSPORT`)

| value | behaviour |
|---|---|
| unset, `NODE_ENV=production` | **fails every job** with `print_transport_unconfigured` — a job is never marked `printed` without a printer |
| unset, other envs | `console` (renders the ticket as text, no hardware needed) |
| `file` | writes raw ESC/POS bytes to `PRINT_DIR/<job-id>.bin` (default `./print-out`) |
| `tcp` | sends bytes to the station's network printer from `PRINT_STATIONS` (`station=host:port`, port defaults to 9100) |
| `usb` | writes raw bytes to the USB printer's character device (`station=/dev/usb/lp0`) |
| `bluetooth` | writes raw bytes to the Bluetooth SPP device the OS bound (`station=/dev/rfcomm0`, macOS `/dev/tty.Printer-SPP`) |
| `simulate` | demo only: random success/failure, never for production |

Other settings: `PRINT_TIMEOUT_MS` (default 5000).

USB and Bluetooth need no extra dependency: the OS exposes the paired/bound
printer as a device node and the agent writes ESC/POS bytes to it. Pairing,
`rfcomm bind` and permissions on `/dev/usb/lp0` are handled on the machine, and
the printer's code page still has to be set to CP1256 for Arabic. A missing or
unopenable node fails the job with `print_device_unavailable:<device>`; pointing
a device transport at a `host:port` station fails with
`print_station_not_a_device` instead of printing nothing.

## Behaviour

- Polls every 3 seconds; claims a job atomically so two agents cannot print the
  same ticket twice.
- Marks `printed` only after the transport accepted the bytes; otherwise
  `failed` with `last_error` and retries up to 5 attempts.
- Retries back off (10s / 30s / 60s / 120s via `next_attempt_at`), so a printer
  that is rebooting for a few minutes heals itself instead of burning all five
  attempts in ~15 seconds. After five attempts the job stays `failed` and shows
  up in `GET /api/print/health`; `POST /api/print/jobs/:id/retry` makes it due
  immediately.
- Recovers jobs stuck in `printing` for more than 2 minutes (a crashed agent)
  back to `queued`.
- Set `RESTAURANT_ID` to the restaurant this agent serves. On a shared database
  (more than one restaurant) it is required: the agent then reads and updates
  only that restaurant's jobs. Leave it unset only when the database serves a
  single restaurant.

## End-to-end check

`node scripts/print-agent-e2e.js` drives this worker against the local database:
one job printed through the `file` transport (it checks the `.bin` exists), then
one job failing against a closed TCP port to watch `failed` → backoff → second
attempt → manual retry → printed. It cleans up the restaurant and files it made.
- Arabic requires the printer's own code page to be set to CP1256; ESC/POS
  carries bytes, not Unicode.
