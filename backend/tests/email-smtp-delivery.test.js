"use strict";

/**
 * Real delivery check: the email service talks to a local SMTP server over a
 * real socket. No mock. The server captures the raw message so the MIME
 * structure and headers are checked as a mail client would receive them.
 */

const net = require("node:net");
const { sendEmail } = require("../src/services/email");

function startFakeSmtp() {
  return new Promise((resolve) => {
    const messages = [];
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      let buffer = "";
      let inData = false;
      let message = "";
      socket.write("220 fake ESMTP\r\n");
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        let idx;
        while ((idx = buffer.indexOf("\r\n")) >= 0) {
          const line = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          if (inData) {
            if (line === ".") {
              inData = false;
              messages.push(message);
              message = "";
              socket.write("250 queued\r\n");
            } else {
              message += line + "\r\n";
            }
            continue;
          }
          if (/^EHLO/i.test(line)) socket.write("250-fake\r\n250 SIZE 1048576\r\n");
          else if (/^AUTH LOGIN/i.test(line)) socket.write("334 VXNlcm5hbWU6\r\n");
          else if (/^DATA/i.test(line)) {
            inData = true;
            socket.write("354 go ahead\r\n");
          } else if (/^QUIT/i.test(line)) {
            socket.write("221 bye\r\n");
            socket.end();
          } else socket.write("250 ok\r\n");
        }
      });
    });
    server.listen(0, "127.0.0.1", () =>
      resolve({
        server,
        port: server.address().port,
        messages,
        close: () =>
          new Promise((done) => {
            for (const s of sockets) s.destroy();
            server.close(() => done());
          }),
      })
    );
  });
}

describe("real SMTP delivery", () => {
  it("sends one multipart verification mail with the expected headers", async () => {
    const smtp = await startFakeSmtp();
    try {
      const result = await sendEmail(
        {
          host: "127.0.0.1",
          port: smtp.port,
          secure: false,
          user: "mailer",
          password: "secret",
          from: "noreply@rman.test",
        },
        {
          to: "owner@example.com",
          subject: "Verify your email",
          text: "Open this link: https://app.example.com/signup.html?verify=abc",
          html: '<div dir="rtl" lang="ar"><p>مرحباً</p><a href="https://app.example.com/signup.html?verify=abc">تأكيد</a></div>',
          fromName: "RMan",
          replyTo: "support@rman.test",
        }
      );
      expect(result).toEqual({ ok: true });
      expect(smtp.messages).toHaveLength(1);

      const raw = smtp.messages[0];
      expect(raw).toContain('From: "RMan" <noreply@rman.test>');
      expect(raw).toContain("To: owner@example.com");
      expect(raw).toContain("Reply-To: support@rman.test");
      expect(raw).toContain("Content-Type: multipart/alternative");
      expect(raw).toContain("Content-Type: text/plain");
      expect(raw).toContain("Content-Type: text/html");
      expect(raw).toContain("https://app.example.com/signup.html?verify=abc");
      expect(raw).toContain("مرحباً");
    } finally {
      await smtp.close();
    }
  });

  it("gives up after the requested timeout when the server stays silent", async () => {
    const sockets = new Set();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {});
      // Accept the connection and never answer.
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
      await expect(
        sendEmail(
          { host: "127.0.0.1", port, secure: false, from: "noreply@rman.test" },
          { to: "owner@example.com", subject: "Verify", text: "x", timeoutMs: 150 }
        )
      ).rejects.toThrow(/smtp timeout/);
    } finally {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
