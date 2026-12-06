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
| `simulate` | demo only: random success/failure, never for production |

Other settings: `PRINT_TIMEOUT_MS` (default 5000).

## Behaviour

- Polls every 3 seconds; claims a job atomically so two agents cannot print the
  same ticket twice.
- Marks `printed` only after the transport accepted the bytes; otherwise
  `failed` with `last_error` and retries up to 5 attempts.
- Recovers jobs stuck in `printing` for more than 2 minutes (a crashed agent)
  back to `queued`.
- Arabic requires the printer's own code page to be set to CP1256; ESC/POS
  carries bytes, not Unicode.
