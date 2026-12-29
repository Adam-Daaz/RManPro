"use strict";

const net = require("node:net");
const tls = require("node:tls");
const { decryptSecret } = require("./mfa");

// Platform inbox used by mail that has no tenant SMTP yet (signup verification).
// PLATFORM_OPS_SMTP_HOST wins; the generic SMTP_* names are the fallback.
function platformSmtpConfig() {
  const prefix = process.env.PLATFORM_OPS_SMTP_HOST ? "PLATFORM_OPS_SMTP_" : "SMTP_";
  const host = process.env[prefix + "HOST"];
  if (!host) return null;
  const secure = String(process.env[prefix + "SECURE"] || "").toLowerCase() === "true";
  return {
    host,
    port: Number(process.env[prefix + "PORT"]) || (secure ? 465 : 587),
    secure,
    user: process.env[prefix + "USER"] || null,
    password: process.env[prefix + "PASSWORD"] || null,
    from: process.env[prefix + "FROM"] || process.env[prefix + "USER"] || null,
  };
}

function getSmtpConfig(smtp) {
  const s = smtp || {};
  return {
    host: s.host || null,
    port: Number(s.port) || (s.secure ? 465 : 587),
    secure: Boolean(s.secure),
    user: s.user || null,
    password: s.password || (s.password_encrypted ? decryptSecret(s.password_encrypted) : null),
    from: s.from || s.user || "noreply@localhost",
  };
}

function readResponse(socket, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const cleanup = () => {
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("timeout", onTimeout);
    };
    const onData = (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split(/\r?\n/);
      const last = lines.filter(Boolean).pop() || "";
      if (/^\d{3} /.test(last)) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = (err) => { cleanup(); reject(err); };
    const onTimeout = () => { cleanup(); reject(new Error("smtp timeout")); };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.setTimeout(timeoutMs, onTimeout);
  });
}

async function command(socket, cmd, timeoutMs = 15000) {
  if (cmd) socket.write(cmd + "\r\n");
  const res = await readResponse(socket, timeoutMs);
  const code = Number(res.slice(0, 3));
  if (code < 200 || code >= 400) {
    throw new Error(`smtp error: ${res.trim()}`);
  }
  return res;
}

// A header value may not contain CR/LF (header injection) and non-ASCII text
// must be RFC 2047 encoded, or Arabic subjects arrive as mojibake.
function headerValue(value) {
  const s = String(value == null ? "" : value).replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7E]*$/.test(s)) return s;
  return `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

// "RMan" <noreply@example.com> when a display name is given and the address
// has no name yet. The name is stripped of quotes and line breaks.
function fromHeader(from, name) {
  const addr = String(from || "");
  if (!name || addr.includes("<")) return headerValue(addr);
  const safeName = String(name).replace(/[\r\n"]+/g, " ").trim();
  if (!safeName) return headerValue(addr);
  return `"${safeName}" <${addr}>`;
}

function buildMime({ from, fromName, to, subject, text, html, replyTo, attachments }) {
  const boundary = "rman-" + Date.now().toString(16);
  const altBoundary = boundary + "-alt";
  // When the message has HTML, the body is multipart/alternative: text first,
  // then HTML. Mail clients that block HTML still show the text part.
  let body;
  if (html) {
    body = [
      `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
      "",
      `--${altBoundary}`,
      'Content-Type: text/plain; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      text || "",
      `--${altBoundary}`,
      'Content-Type: text/html; charset="utf-8"',
      "Content-Transfer-Encoding: 8bit",
      "",
      html,
      `--${altBoundary}--`,
    ].join("\r\n");
  } else {
    body = ['Content-Type: text/plain; charset="utf-8"', "Content-Transfer-Encoding: 8bit", "", text || ""].join(
      "\r\n"
    );
  }
  const parts = [`--${boundary}`, body];
  for (const att of attachments || []) {
    parts.push(`--${boundary}`);
    parts.push(`Content-Type: ${att.contentType || "application/octet-stream"}; name="${att.filename}"`);
    parts.push(`Content-Disposition: attachment; filename="${att.filename}"`);
    parts.push("Content-Transfer-Encoding: base64");
    parts.push("");
    parts.push(Buffer.from(att.content).toString("base64").replace(/(.{76})/g, "$1\n"));
  }
  parts.push(`--${boundary}--`);
  const headers = [
    `From: ${fromHeader(from, fromName)}`,
    `To: ${headerValue(to)}`,
    `Subject: ${headerValue(subject)}`,
    ...(replyTo ? [`Reply-To: ${headerValue(replyTo)}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
  ].join("\r\n");
  return headers + "\r\n" + parts.join("\r\n") + "\r\n";
}

function connectSocket(cfg, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const opts = { host: cfg.host, port: cfg.port };
    let socket;
    const timer = setTimeout(() => {
      reject(new Error("smtp timeout"));
      if (socket) socket.destroy();
    }, timeoutMs);
    const onConnect = () => {
      clearTimeout(timer);
      resolve(socket);
    };
    socket =
      cfg.secure || cfg.port === 465 ? tls.connect(opts, onConnect) : net.connect(opts, onConnect);
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function upgradeToTls(socket, host, timeoutMs = 15000) {
  const tlsSocket = tls.connect({ socket, servername: host });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("smtp timeout")), timeoutMs);
    tlsSocket.once("secureConnect", () => {
      clearTimeout(timer);
      resolve();
    });
    tlsSocket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  tlsSocket.setMaxListeners(50);
  return tlsSocket;
}

async function sendEmail(smtp, message) {
  const cfg = getSmtpConfig(smtp);
  if (!cfg.host) return { ok: false, skipped: true, reason: "smtp not configured" };

  const { to, subject, text, html, fromName, replyTo, attachments } = message || {};
  // A caller can ask for a shorter socket timeout (signup must answer fast).
  const timeoutMs = Number(message && message.timeoutMs) > 0 ? Number(message.timeoutMs) : 15000;
  const mime = buildMime({
    from: cfg.from,
    fromName,
    to,
    subject,
    text,
    html,
    replyTo,
    attachments,
  });

  let socket = await connectSocket(cfg, timeoutMs);
  socket.setMaxListeners(50);

  try {
    await command(socket, null, timeoutMs); // greeting
    const ehlo = await command(socket, "EHLO rman", timeoutMs);

    // STARTTLS upgrade for plain (non-implicit-TLS) connections when offered.
    if (!(cfg.secure || cfg.port === 465) && /STARTTLS/i.test(ehlo)) {
      await command(socket, "STARTTLS", timeoutMs);
      socket = await upgradeToTls(socket, cfg.host, timeoutMs);
      await command(socket, "EHLO rman", timeoutMs);
    }

    if (cfg.user) {
      await command(socket, "AUTH LOGIN", timeoutMs);
      await command(socket, Buffer.from(cfg.user).toString("base64"), timeoutMs);
      await command(socket, Buffer.from(cfg.password || "").toString("base64"), timeoutMs);
    }
    await command(socket, `MAIL FROM:<${cfg.from}>`, timeoutMs);
    await command(socket, `RCPT TO:<${to}>`, timeoutMs);
    await command(socket, "DATA", timeoutMs);
    socket.write(mime + "\r\n.\r\n");
    await readResponse(socket, timeoutMs);
    await command(socket, "QUIT", timeoutMs);
    return { ok: true };
  } finally {
    socket.end();
  }
}

module.exports = { sendEmail, getSmtpConfig, buildMime, platformSmtpConfig };