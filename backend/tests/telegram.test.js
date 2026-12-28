"use strict";

const { sendMessage } = require("../src/services/telegram");

describe("telegram sendMessage", () => {
  const originalFetch = global.fetch;
  const originalToken = process.env.TELEGRAM_BOT_TOKEN;

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = originalToken;
  });

  it("returns no_bot_token when no token", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;
    const res = await sendMessage("123", "hi", { botToken: "" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_bot_token");
  });

  it("returns no_chat_id when chat missing", async () => {
    const res = await sendMessage("", "hi", { botToken: "tok" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_chat_id");
  });

  it("sends and returns ok on success", async () => {
    global.fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, result: { message_id: 1 } }),
    }));
    const res = await sendMessage("123", "hello", { botToken: "tok" });
    expect(res.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalled();
  });

  it("returns reason on failure", async () => {
    global.fetch = jest.fn(async () => ({
      ok: false,
      status: 400,
      json: async () => ({ ok: false, description: "Bad Request" }),
    }));
    const res = await sendMessage("123", "hello", { botToken: "tok" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("Bad Request");
  });
});
