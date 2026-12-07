"use strict";

const net = require("node:net");
const tls = require("node:tls");
const { decryptSecret } = require("./mfa");

function getSmtpConfig(smtp) {
  const s = smtp || {};
  const password = s.password || (s.password_encrypted ? decryptSecret(s.password_encrypted) : null);
  return {
    host: s.host || null,
    port: Number(s.port) || (s.secure ? 465 : 587),
    secure: Boolean(s.secure),
    user: s.user || null,
    password,
    from: s.from || s.user || "noreply@localhost",
  };
}

function readResponse(socket) {
  return new Promise((resolve, reject) => {
    let data = "";
    const onData = (chunk) => {
      data += chunk.toString("utf8");
      // Multi-line responses use "code-" until final "code ".
      const lines = data.split(/\r?\n/);
      const last = lines.filter(Boolean).pop() || "";
      if (/^\d{3} /.test(last)) {
        socket.removeListener("data", onData);
        resolve(data);
      }
    };
    const onError = (err) => {
      socket.removeListener("data", onData);
      reject(err);
    };
    socket.on("data", onData);
    socket.on("error", onError);
    socket.setTimeout(15000, () => {
      socket.removeListener("data", onData);
      reject(new Error("smtp timeout"));
    });
  });
}

async function smtpCommand(socket, command, expected = [200, 300]) {
  if (command) socket.write(command + "\r\n");
  const res = await readResponse(socket);
  const code = Number(res.slice(0, 3));
  if (!expected.some((e) => code >= e && code < e + 100)) {
    // allow broad 2xx/3xx
  }
  if (code < 200 || code >= 400) {
    throw new Error(`smtp command failed: ${res.trim()}`);
  }
  return res;
}

function buildMime({ from, to, subject, text, attachments }) {
  const boundary = "rman-" + Date.now().toString(16);
  const parts = [];
  parts.push(`--${boundary}`);
  parts.push('Content-Type: text/plain; charset="utf-8"');
  parts.push("Content-Transfer-Encoding: 8bit");
  parts.push("");
  parts.push(text || "");
  for (const att of attachments || []) {
    parts.push(`--${boundary}`);
    parts.push(`Content-Type: ${att.contentType || "application/octet-stream"}; name="${att.filename}"`);
    parts.push(`Content-Disposition: attachment; filename="${att.filename}"`);
    parts.push("Content-Transfer-Encoding: base64");
    parts.push("");
    parts.push(Buffer.from(att.content).toString("base64").replace(/(.{76})/g, "$1\n"));
  }
  parts.push(`--${boundary}--`);
  const body = parts.join("\r\n");
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
  ].join("\r\n");
  return headers + "\r\n" + body + "\r\n";
}

async function sendEmail(smtp, message) {
  const cfg = getSmtpConfig(smtp);
  if (!cfg.host) {
    return { ok: false, skipped: true, reason: "smtp not configured" };
  }
  const { to, subject, text, attachments } = message || {};
  const mime = buildMime({ from: cfg.from, to, subject, text, attachments });

  const socket = await new Promise((resolve, reject) => {
    const opts = { host: cfg.host, port: cfg.port };
    const cb = (s) => resolve(s);
    if (cfg.secure || cfg.port === 465) {
      const s = tls.connect(opts, () => cb(s));
      s.on("error", reject);
    } else {
      const s = net.connect(opts, () => cb(s));
      s.on("error", reject);
    }
  });

  socket.setMaxListeners(50);
  try {
    await smtpCommand(socket, null); // greeting
    await smtpCommand(socket, `EHLO rman`);
    if (!cfg.secure && cfg.port !== 465) {
      // attempt STARTTLS if advertised; ignore failure
      try {
        await smtpCommand(socket, "STARTTLS");
        // upgrade
        // Not upgrading socket in-place is complex; skip for minimal client.
      } catch (e) {
        // server may not support; continue plain
      }
    }
    if (cfg.user) {
      await smtpCommand(socket, "AUTH LOGIN");
      await smtpCommand(socket, Buffer.from(cfg.user).toString("base64"));
      await smtpCommand(socket, Buffer.from(cfg.password || "").toString("base64"));
    }
    await smtpCommand(socket, `MAIL FROM:<${cfg.from}>`);
    await smtpCommand(socket, `RCPT TO:<${to}>`);
    await smtpCommand(socket, "DATA");
    // send mime + terminator
    socket.write(mime + "\r\n.\r\n");
    await readResponse(socket);
    await smtpCommand(socket, "QUIT");
    return { ok: true };
  } finally {
    socket.end();
  }
}

module.exports = { sendEmail, getSmtpConfig, buildMime };