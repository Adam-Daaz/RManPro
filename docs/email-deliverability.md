# Email deliverability (RMan)

Signup verification mail leaves through the platform inbox. These settings
help it reach the inbox instead of the spam folder.

## Sender and reply address

- `PLATFORM_OPS_SMTP_HOST`, `PLATFORM_OPS_SMTP_PORT`, `PLATFORM_OPS_SMTP_SECURE`,
  `PLATFORM_OPS_SMTP_USER`, `PLATFORM_OPS_SMTP_PASSWORD`, `PLATFORM_OPS_SMTP_FROM`
  set the platform mail server. When `PLATFORM_OPS_SMTP_HOST` is empty, the
  generic `SMTP_*` names are used.
- The verification mail shows the sender name "RMan". Set
  `VERIFY_EMAIL_FROM_NAME` to change it.
- Set `VERIFY_EMAIL_REPLY_TO` to a monitored inbox (for example
  `support@your-domain.com`) so a reply reaches a person. When it is empty the
  mail has no `Reply-To` header.
- `/health` shows `smtp.verification_ready`. When it is `false`, signup
  verification mail is skipped, the admin is unlocked without a verified
  email, and the server logs a warning at startup.

## SPF and DKIM

Set both records in the DNS of the domain in `PLATFORM_OPS_SMTP_FROM`.

- **SPF** (TXT record on the domain): list the mail server that is allowed to
  send for the domain. For example, when the mail server is
  `smtp.your-provider.com`, the provider usually documents the exact include
  to add, such as `v=spf1 include:spf.your-provider.com -all`.
- **DKIM** (TXT record on `selector._domainkey.your-domain.com`): enable DKIM
  in the mail provider panel, then copy the public key record it shows into
  DNS. Keep the private key only at the provider.
- Optional: add a **DMARC** TXT record on `_dmarc.your-domain.com`, for
  example `v=DMARC1; p=none; rua=mailto:dmarc@your-domain.com`, and tighten
  it to `quarantine` after the reports look clean.

Check the records with a DNS lookup tool before a release. A wrong SPF record
or a missing DKIM key is the most common reason verification mail lands in
spam.

## Timeouts and retries

- `VERIFY_EMAIL_TIMEOUT_MS` (default 4000): socket timeout for one try.
- `VERIFY_EMAIL_ATTEMPTS` (default 2): tries before the account is unlocked.
- `VERIFY_EMAIL_RETRY_DELAY_MS` (default 500): wait between tries.
