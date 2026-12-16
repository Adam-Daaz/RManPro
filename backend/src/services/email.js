"use strict";

const net = require("node:net");
const tls = require("node:tls");
const { decryptSecret } = require("./mfa");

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

function readResponse(socket) {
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
    socket.setTimeout(15000, onTimeout);
  });
}

async function command(socket, cmd) {
  if (cmd) socket.write(cmd + "\r\n");
  const res = await readResponse(socket);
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

function buildMime({ from, to, subject, text, html, attachments }) {
  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  const hasHtml = typeof html === "string" && html.trim() !== "";

  let altBoundary = null;
  let bodyPart = null;
  if (hasHtml) {
    altBoundary = "rman-alt-" + Date.now().toString(16);
    bodyPart =
      "Content-Type: multipart/alternative; boundary=\"" + altBoundary + "\"\r\n\r\n" +
      "--" + altBoundary + "\r\n" +
      'Content-Type: text/plain; charset="utf-8"\r\n' +
      "Content-Transfer-Encoding: 8bit\r\n\r\n" +
      (text || "") + "\r\n" +
      "--" + altBoundary + "\r\n" +
      'Content-Type: text/html; charset="utf-8"\r\n' +
      "Content-Transfer-Encoding: 8bit\r\n\r\n" +
      html + "\r\n" +
      "--" + altBoundary + "--\r\n";
  } else {
    bodyPart = 'Content-Type: text/plain; charset="utf-8"\r\nContent-Transfer-Encoding: 8bit\r\n\r\n' + (text || "");
  }

  if (!hasAttachments) {
    if (hasHtml) {
      const headers = [
        "From: " + headerValue(from),
        "To: " + headerValue(to),
        "Subject: " + headerValue(subject),
        "MIME-Version: 1.0",
        'Content-Type: multipart/alternative; boundary="' + altBoundary + '"',
        "",
      ].join("\r\n");
      return headers + "\r\n" +
        "--" + altBoundary + "\r\n" +
        'Content-Type: text/plain; charset="utf-8"\r\n' +
        "Content-Transfer-Encoding: 8bit\r\n\r\n" +
        (text || "") + "\r\n" +
        "--" + altBoundary + "\r\n" +
        'Content-Type: text/html; charset="utf-8"\r\n' +
        "Content-Transfer-Encoding: 8bit\r\n\r\n" +
        html + "\r\n" +
        "--" + altBoundary + "--\r\n";
    }
    const headers = [
      "From: " + headerValue(from),
      "To: " + headerValue(to),
      "Subject: " + headerValue(subject),
      "MIME-Version: 1.0",
      'Content-Type: text/plain; charset="utf-8"',
      "",
    ].join("\r\n");
    return headers + "\r\n" + (text || "") + "\r\n";
  }

  const boundary = "rman-" + Date.now().toString(16);
  const parts = ["--" + boundary, bodyPart];
  for (const att of attachments) {
    parts.push("--" + boundary);
    parts.push("Content-Type: " + (att.contentType || "application/octet-stream") + '; name="' + att.filename + '"');
    parts.push('Content-Disposition: attachment; filename="' + att.filename + '"');
    parts.push("Content-Transfer-Encoding: base64");
    parts.push("");
    parts.push(Buffer.from(att.content).toString("base64").replace(/(.{76})/g, "$1\n"));
  }
  parts.push("--" + boundary + "--");
  const headers = [
    "From: " + headerValue(from),
    "To: " + headerValue(to),
    "Subject: " + headerValue(subject),
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    "",
  ].join("\r\n");
  return headers + "\r\n" + parts.join("\r\n") + "\r\n";
}

function connectSocket(cfg) {
  return new Promise((resolve, reject) => {
    const opts = { host: cfg.host, port: cfg.port };
    if (cfg.secure || cfg.port === 465) {
      const s = tls.connect(opts, () => resolve(s));
      s.on("error", reject);
    } else {
      const s = net.connect(opts, () => resolve(s));
      s.on("error", reject);
    }
  });
}

async function upgradeToTls(socket, host) {
  const tlsSocket = tls.connect({ socket, servername: host });
  await new Promise((resolve, reject) => {
    tlsSocket.once("secureConnect", resolve);
    tlsSocket.once("error", reject);
  });
  tlsSocket.setMaxListeners(50);
  return tlsSocket;
}

async function sendEmail(smtp, message) {
  const cfg = getSmtpConfig(smtp);
  if (!cfg.host) return { ok: false, skipped: true, reason: "smtp not configured" };

  const { to, subject, text, html, attachments } = message || {};
  const mime = buildMime({ from: cfg.from, to, subject, text, html, attachments });

  let socket = await connectSocket(cfg);
  socket.setMaxListeners(50);

  try {
    await command(socket, null); // greeting
    const ehlo = await command(socket, "EHLO rman");

    // STARTTLS upgrade for plain (non-implicit-TLS) connections when offered.
    if (!(cfg.secure || cfg.port === 465) && /STARTTLS/i.test(ehlo)) {
      await command(socket, "STARTTLS");
      socket = await upgradeToTls(socket, cfg.host);
      await command(socket, "EHLO rman");
    }

    if (cfg.user) {
      await command(socket, "AUTH LOGIN");
      await command(socket, Buffer.from(cfg.user).toString("base64"));
      await command(socket, Buffer.from(cfg.password || "").toString("base64"));
    }
    await command(socket, `MAIL FROM:<${cfg.from}>`);
    await command(socket, `RCPT TO:<${to}>`);
    await command(socket, "DATA");
    socket.write(mime + "\r\n.\r\n");
    await readResponse(socket);
    await command(socket, "QUIT");
    return { ok: true };
  } finally {
    socket.end();
  }
}

module.exports = { sendEmail, getSmtpConfig, buildMime };