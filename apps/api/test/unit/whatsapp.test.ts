import { describe, expect, it, vi } from "vitest";
import { createMetrics } from "../../src/lib/metrics.js";
import { CloudWhatsApp, noWhatsApp, SendError } from "../../src/modules/whatsapp/client.js";
import type { OutMessage } from "../../src/modules/whatsapp/outbox.js";
import { sendMessage } from "../../src/modules/whatsapp/sender.js";

const client = (...answers: (Response | Error)[]) => {
  const calls: string[] = [];
  const impl: typeof fetch = (url) => {
    calls.push(url instanceof Request ? url.url : url.toString());
    const a = answers.shift()!;
    return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
  };
  return Object.assign(new CloudWhatsApp("token", { apiVersion: "v26.0", timeoutMs: 1000, fetch: impl }), { calls });
};
const info = (url: string, size = 5) => Response.json({ url, mime_type: "image/jpeg", file_size: size });

describe("media download", () => {
  it("looks the photo up, then downloads it from Meta's CDN", async () => {
    const wa = client(info("https://lookaside.fbsbx.com/x"), new Response("photo"));
    expect((await wa.media("1", 100)).data.toString()).toBe("photo");
    expect(wa.calls).toEqual(["https://graph.facebook.com/v26.0/1", "https://lookaside.fbsbx.com/x"]);
  });
  it.each(["http://lookaside.fbsbx.com/x", "https://169.254.169.254/latest", "https://fbsbx.com.evil.example/x"])(
    "never sends the token to %s",
    async (url) => {
      const wa = client(info(url));
      await expect(wa.media("1", 100)).rejects.toThrow("not on Meta's CDN");
      expect(wa.calls).toHaveLength(1);
    },
  );
  it("refuses files over the limit, announced or not", async () => {
    await expect(client(info("https://lookaside.fbsbx.com/x", 101)).media("1", 100)).rejects.toThrow("over 100 bytes");
    await expect(client(info("https://lookaside.fbsbx.com/x"), new Response("x".repeat(101))).media("1", 100)).rejects.toThrow("over 100");
  });
  it("can be tried again after a 5xx or a timeout, not after a 404", async () => {
    await expect(client(new Response("", { status: 503 })).media("1", 9)).rejects.toMatchObject({ retryable: true });
    await expect(client(new Error("timeout")).media("1", 9)).rejects.toMatchObject({ retryable: true });
    await expect(client(new Response("", { status: 404 })).media("1", 9)).rejects.toMatchObject({ retryable: false });
  });
});

describe("replies", () => {
  const message: OutMessage = { id: 1, attempts: 1, to: "33600000000", body: "Bien reçu", phoneNumberId: "1" };
  const run = async (m: OutMessage, send: () => Promise<string>, enabled = true) => {
    const outbox = { done: vi.fn(() => Promise.resolve()), retry: vi.fn(() => Promise.resolve()) };
    const whatsapp = enabled ? { ...noWhatsApp, enabled, send } : noWhatsApp;
    await sendMessage(m, { outbox, whatsapp, metrics: createMetrics(), log: { error() {} }, maxAttempts: 3, random: () => 1 });
    return outbox;
  };
  it("records the id of a sent message", async () =>
    expect((await run(message, () => Promise.resolve("wamid.1"))).done).toHaveBeenCalledWith(1, "sent", { providerId: "wamid.1" }));
  it("tries again only if Meta did not take it, and not forever", async () => {
    const down = () => Promise.reject(new SendError("WhatsApp API returned 503", true));
    expect((await run(message, down)).retry).toHaveBeenCalledWith(1, 2000, "WhatsApp API returned 503");
    expect((await run({ ...message, attempts: 3 }, down)).done).toHaveBeenCalledWith(1, "failed", { error: "WhatsApp API returned 503" });
    expect((await run(message, () => Promise.reject(new SendError("no", false)))).done).toHaveBeenCalledWith(1, "failed", { error: "no" });
  });
  it("skips without a token or a number", async () => {
    expect((await run(message, () => Promise.resolve(""), false)).done).toHaveBeenCalledWith(1, "skipped", expect.anything());
    expect((await run({ ...message, phoneNumberId: null }, () => Promise.resolve(""))).done).toHaveBeenCalledWith(
      1,
      "skipped",
      expect.anything(),
    );
  });
});
