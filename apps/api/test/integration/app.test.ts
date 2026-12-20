import { createHmac } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";
import { loadConfig } from "../../src/config.js";
import { createMetrics } from "../../src/lib/metrics.js";
import { migrate } from "../../src/lib/migrate.js";
import { ApiKeyRepository } from "../../src/modules/auth/repository.js";
import { LlmError, noLlm, type Llm, type LlmReading } from "../../src/modules/llm/claude.js";
import type { Reading } from "../../src/modules/receipts/reading.js";
import { ReceiptRepository, type StoredReceipt } from "../../src/modules/receipts/repository.js";
import { runReceipt, type RunDeps } from "../../src/modules/receipts/run.js";
import { SendError } from "../../src/modules/whatsapp/client.js";
import { OutboxRepository } from "../../src/modules/whatsapp/outbox.js";
import { inject } from "../inject.js";

const adminUrl = process.env.DATABASE_URL;
const dbName = `receiptledger_test_${process.pid}_${Date.now()}`;
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("photo")]);
const SECRET = "app-secret";
const COMPANY = { name: "Atelier Durand", siren: "900 000 001", waPhoneNumberId: "100200300", employeeAccount: "467000" };
const LEA = { name: "Léa Martin", phone: "+33 6 12 34 56 78", code: "martin" };
const MEAL = ["Brasserie des Halles", "12/12/2026", "TOTAL TTC 81,60", "10% 57,82 5,78", "20% 15,00 3,00"].join("\n");
const CORRECTION: Reading = {
  kind: "receipt",
  supplier: "Le Zinc",
  issuedOn: "2026-12-12",
  category: "meal",
  total: 11_000,
  vat: [{ rate: 1000, base: 10_000, tax: 1000 }],
  customer: "Atelier Durand",
};
type Detail = StoredReceipt & { deduction: { vat: number; reason: string; recoverable: number } | null; lines: unknown[] };

describe.skipIf(!adminUrl)("receipt-ledger (Postgres, stubbed WhatsApp, OCR and Claude)", () => {
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let build: (env?: Record<string, string>, isShuttingDown?: () => boolean, db?: pg.Pool) => ReturnType<typeof buildApp>;
  let key: string;
  let otherKey: string;
  let lea: number;
  let sequence = 0;

  const send = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object, k = key) =>
    inject(app, { method, url, headers: { authorization: `Bearer ${k}` }, ...(payload ? { payload } : {}) });
  const signed = (payload: string, secret = SECRET) =>
    inject(app, {
      method: "POST",
      url: "/webhooks/whatsapp",
      headers: {
        "content-type": "application/json",
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`,
      },
      payload,
    });
  const webhook = (m: object, to = COMPANY.waPhoneNumberId) =>
    JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ changes: [{ value: { metadata: { phone_number_id: to }, messages: [{ from: "33612345678", ...m }] } }] }],
    });
  /** One message from Léa; returns its id and what became of it. */
  const message = async (m: object, to?: string) => {
    const id = `wamid.${++sequence}`;
    const res = await signed(webhook({ id, ...m }, to));
    expect(res.statusCode).toBe(200);
    return { id, result: (res.json() as { results: string[] }).results[0] };
  };
  const photo = (caption?: string, replyTo?: string) =>
    message({ type: "image", image: { id: "media", ...(caption ? { caption } : {}) }, ...(replyTo ? { context: { id: replyTo } } : {}) });
  const text = (body: string) => message({ type: "text", text: { body } });

  const work = async (o: Partial<RunDeps> & { text?: string } = {}) => {
    const repo = new ReceiptRepository(pool);
    for (const job of await repo.claim(50, 60_000))
      await runReceipt(job, {
        repo,
        llm: noLlm,
        whatsapp: {
          media: () => Promise.resolve({ data: Buffer.concat([JPEG, Buffer.from(String(++sequence))]), mediaType: "image/jpeg" }),
        },
        ocr: () => Promise.resolve(o.text ?? MEAL),
        pdfText: () => Promise.resolve(o.text ?? MEAL),
        metrics: createMetrics(),
        log: { warn() {} },
        maxAttempts: 3,
        random: () => 0,
        today: () => "2026-12-20",
        ...o,
      });
  };
  const list = async (query = "") => (await send("GET", `/v1/receipts${query}`)).json() as { receipts: StoredReceipt[]; total: number };
  const last = async () => (await list()).receipts[0]!;
  const detail = async (id: number) => (await send("GET", `/v1/receipts/${id}`)).json() as Detail;
  /** Sends the replies that wait, as the worker would, and returns them. */
  const replies = async () => {
    const outbox = new OutboxRepository(pool);
    const messages = await outbox.claim(50, 60_000);
    for (const m of messages) await outbox.done(m.id, "sent", { providerId: `reply.${m.id}` });
    return messages.map((m) => ({ ...m, providerId: `reply.${m.id}` }));
  };
  const upload = (body: object = {}) => send("POST", "/v1/receipts", { employeeId: lea, file: JPEG.toString("base64"), ...body });
  /** A receipt that waits for approval. */
  const ready = async (change: object = {}) => {
    await photo();
    await work();
    const { id } = await last();
    expect((await send("PUT", `/v1/receipts/${id}`, { ...CORRECTION, ...change })).statusCode).toBe(200);
    return id;
  };

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl });
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    // pool.end() returns before its last sockets close, and DROP DATABASE then cuts them off.
    pool.on("error", () => {});
    await Promise.all([migrate(pool), migrate(pool)]);
    build = (env = {}, isShuttingDown = () => false, db = pool) =>
      buildApp({
        config: loadConfig({
          DATABASE_URL: url.toString(),
          LOG_LEVEL: "silent",
          RATE_LIMIT_PER_MINUTE: "5000",
          UPLOAD_RATE_LIMIT_PER_MINUTE: "500",
          WHATSAPP_APP_SECRET: SECRET,
          WHATSAPP_VERIFY_TOKEN: "verify-me",
          ...env,
        }),
        pool: db,
        metrics: createMetrics(),
        isShuttingDown,
      });
    app = build();
    const keys = new ApiKeyRepository(pool);
    key = await keys.create("test");
    otherKey = await keys.create("other");
  });
  beforeEach(async () => {
    await pool.query("TRUNCATE companies, employees, inbound, receipts, entries, exports, outbox RESTART IDENTITY");
    expect((await send("PUT", "/v1/company", COMPANY)).statusCode).toBe(200);
    lea = ((await send("POST", "/v1/employees", LEA)).json() as { id: number }).id;
  });
  afterAll(async () => {
    await pool.end();
    await admin.query(`DROP DATABASE ${dbName} WITH (FORCE)`);
    await admin.end();
  });

  it("goes from a photo on WhatsApp to a line in the ledger file", async () => {
    expect((await photo("Déjeuner avec Mme Petit, cliente")).result).toBe("receipt");
    await work();
    const first = await last();
    expect(first).toMatchObject({ status: "review", problems: [], readBy: "ocr", category: "client_meal", employee: "Léa Martin" });
    expect((await detail(first.id)).deduction).toEqual({ vat: 0, reason: "write_name", recoverable: 878 });
    const [answer] = await replies();
    expect(answer!.body).toContain("8,78 € de TVA seraient perdus. Écrivez « Atelier Durand »");

    // The employee stamps the bill and answers with a new photo.
    expect((await photo(undefined, answer!.providerId)).result).toBe("replacement");
    await work({ text: `${MEAL}\nATELIER DURAND SAS` });
    const second = await last();
    expect((await detail(first.id)).status).toBe("replaced");
    expect(second).toMatchObject({ note: "Déjeuner avec Mme Petit, cliente", category: "client_meal", duplicates: [] });
    expect((await replies())[0]!.body).toBe("Bien reçu : Brasserie des Halles, 81,60 €, 12/12/2026.");

    const approved = await send("POST", `/v1/receipts/${second.id}/approve`, {});
    expect(approved.json()).toMatchObject({
      status: "approved",
      entryNumber: 1,
      deduction: null,
      lines: [{ debit: 7282 }, { debit: 878 }, { credit: 8160 }],
    });
    expect((await send("GET", "/v1/exports")).json()).toMatchObject({ pending: { entries: 1, total: 8160, vat: 878 }, exports: [] });
    const made = await send("POST", "/v1/exports");
    expect(made.statusCode).toBe(201);
    const file = await send("GET", `/v1/exports/${(made.json() as { id: number }).id}/file`);
    expect(file.headers["content-disposition"]).toBe("attachment; filename=900000001-notes-de-frais-1.txt");
    const rows = file.body.trim().split("\r\n").slice(1);
    expect(rows.map((r) => r.split("\t").filter((_, i) => [2, 4, 6, 11, 12].includes(i)))).toEqual([
      ["NDF000001", "625700", "", "72,82", "0,00"],
      ["NDF000001", "445660", "", "8,78", "0,00"],
      ["NDF000001", "467000", "MARTIN", "0,00", "81,60"],
    ]);
    expect((await send("POST", "/v1/exports")).statusCode).toBe(409);
    expect((await send("GET", "/v1/exports")).json()).toMatchObject({ pending: { entries: 0 }, total: 1, exports: [{ entries: 1 }] });
  });

  describe("WhatsApp webhook", () => {
    it("answers Meta's handshake only with the right token", async () => {
      const url = (token: string) => `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=123`;
      expect((await inject(app, url("verify-me"))).body).toBe("123");
      expect((await inject(app, url("wrong"))).statusCode).toBe(403);
    });
    it("refuses a missing or wrong signature and a body that is not Meta's", async () => {
      const body = webhook({ id: "x", type: "text", text: { body: "hi" } });
      expect((await signed(body, "wrong")).statusCode).toBe(401);
      const unsigned = {
        method: "POST",
        url: "/webhooks/whatsapp",
        headers: { "content-type": "application/json" },
        payload: body,
      } as const;
      expect((await inject(app, unsigned)).statusCode).toBe(401);
      expect((await signed('{"object":1}')).statusCode).toBe(400);
      expect((await list()).total).toBe(0);
    });
    it("is closed until it is configured", async () => {
      const closed = build({ WHATSAPP_APP_SECRET: "", WHATSAPP_VERIFY_TOKEN: "" });
      expect((await inject(closed, "/webhooks/whatsapp")).statusCode).toBe(503);
      expect((await inject(closed, { method: "POST", url: "/webhooks/whatsapp", payload: {} })).statusCode).toBe(503);
    });
    it("stores a message once, also when it is delivered many times at once", async () => {
      const body = webhook({ id: "wamid.same", type: "image", image: { id: "media" } });
      const results = await Promise.all(Array.from({ length: 8 }, () => signed(body)));
      const outcomes = results.map((r) => (r.json() as { results: string[] }).results[0]);
      expect(outcomes.filter((o) => o === "receipt")).toHaveLength(1);
      expect(outcomes.filter((o) => o === "duplicate")).toHaveLength(7);
      expect((await list()).total).toBe(1);
    });
    it("ignores strangers, former employees and unknown company numbers without an answer", async () => {
      expect((await message({ from: "33699999999", type: "text", text: { body: "hi" } })).result).toBe("unknown");
      expect((await message({ type: "text", text: { body: "hi" } }, "999999")).result).toBe("unknown");
      expect((await send("DELETE", `/v1/employees/${lea}`)).statusCode).toBe(204);
      expect((await photo()).result).toBe("unknown");
      expect(await replies()).toEqual([]);
    });
    it("takes a text as a note on the last open receipt, and explains itself if there is none", async () => {
      expect((await text("bonjour")).result).toBe("help");
      await photo("Déjeuner");
      expect((await text("avec M. Roux")).result).toBe("note");
      expect((await last()).note).toBe("Déjeuner / avec M. Roux");
      expect((await replies()).map((r) => r.body)).toEqual([expect.stringContaining("Envoyez une photo"), "C'est noté."]);
      expect((await message({ type: "audio" })).result).toBe("help");
    });
    it("does not replace a booked receipt: the new photo is a new one", async () => {
      const id = await ready();
      const [answer] = await replies();
      await send("POST", `/v1/receipts/${id}/approve`, {});
      expect((await photo(undefined, answer!.providerId)).result).toBe("receipt");
      expect((await detail(id)).status).toBe("approved");
    });
  });

  describe("reading", () => {
    const claude = (change: Partial<LlmReading> = {}): Llm => ({
      enabled: true,
      readReceipt: () =>
        Promise.resolve({
          kind: "receipt",
          supplier: "Le Zinc",
          issuedOn: "2026-12-12",
          category: "meal",
          total: 1100,
          vat: [{ rate: 1000, base: 1000, tax: 100 }],
          customer: "ATELIER DURAND",
          foreign: null,
          other: false,
          ...change,
        }),
    });
    const broken = (retryable: boolean): Llm => ({ enabled: true, readReceipt: () => Promise.reject(new LlmError("down", retryable)) });

    it("uses Claude when there is a key", async () => {
      await photo();
      await work({ llm: claude() });
      expect(await last()).toMatchObject({ readBy: "claude", supplier: "Le Zinc", problems: [] });
    });
    it("checks Claude's sums like any other", async () => {
      await photo();
      await work({ llm: claude({ total: 1200 }) });
      expect((await last()).problems).toEqual(["The VAT lines add up to 11.00 €, the total is 12.00 €"]);
    });
    it("leaves foreign money and other pictures to a person", async () => {
      await photo();
      await work({ llm: claude({ foreign: "CHF" }) });
      expect((await last()).problems).toEqual(["The receipt is in CHF: enter the amounts in euros"]);
      expect((await send("POST", `/v1/receipts/${(await last()).id}/approve`, {})).statusCode).toBe(409);
      await photo();
      await work({ llm: claude({ other: true }) });
      expect(await last()).toMatchObject({ supplier: null, problems: expect.arrayContaining(["This does not look like a receipt"]) });
    });
    it("tries Claude again while it is down, then falls back to OCR", async () => {
      await photo();
      await work({ llm: broken(true) });
      expect((await last()).status).toBe("queued");
      await work({ llm: broken(true) });
      await work({ llm: broken(true) });
      expect(await last()).toMatchObject({ status: "review", readBy: "ocr", supplier: "Brasserie des Halles" });
      await photo();
      await work({ llm: broken(false) });
      expect((await last()).readBy).toBe("ocr");
    });
    it("tries a failed download again, then tells the employee", async () => {
      const whatsapp = { media: () => Promise.reject(new SendError("WhatsApp API returned 503", true)) };
      await photo();
      await work({ whatsapp });
      await work({ whatsapp });
      expect(await replies()).toEqual([]);
      await work({ whatsapp });
      expect(await last()).toMatchObject({ status: "review", problems: ["The photo could not be downloaded: WhatsApp API returned 503"] });
      expect((await replies())[0]!.body).toContain("n'a pas pu être ouvert");
    });
    it("refuses a file that is not what it claims", async () => {
      await photo();
      await work({ whatsapp: { media: () => Promise.resolve({ data: Buffer.from("<html>"), mediaType: "image/jpeg" }) } });
      expect((await last()).problems).toEqual(["The file is not a photo or a PDF"]);
      expect((await send("GET", `/v1/receipts/${(await last()).id}/file`)).statusCode).toBe(404);
    });
    it("stores one result if two workers read the same receipt", async () => {
      await photo();
      const repo = new ReceiptRepository(pool);
      const [slow] = await repo.claim(1, 0);
      await work();
      expect((await last()).status).toBe("review");
      const outcome = { problems: [], readBy: null, reading: CORRECTION, file: null, reply: "late" };
      expect(await repo.finish(slow!, outcome)).toBe(false);
      expect((await replies()).map((r) => r.body)).not.toContain("late");
    });
    it("gives a job back at once when the worker stops", async () => {
      await photo();
      await work({ llm: broken(true), signal: AbortSignal.abort() });
      const [job] = await new ReceiptRepository(pool).claim(1, 0);
      expect(job).toMatchObject({ attempts: 2 });
    });
  });

  describe("upload", () => {
    it("takes the same file once, and shows it again", async () => {
      const both = await Promise.all([upload(), upload()]);
      expect(both.map((r) => r.statusCode).sort()).toEqual([200, 202]);
      const { id } = both[0].json() as { id: number };
      await work();
      const file = await inject(app, { url: `/v1/receipts/${id}/file`, headers: { authorization: `Bearer ${key}` } });
      expect(file.headers).toMatchObject({ "content-type": "image/jpeg", "x-content-type-options": "nosniff" });
      // Nobody wrote on WhatsApp, so nobody gets an answer there.
      expect(await replies()).toEqual([]);
    });
    it.each([
      [{ file: Buffer.from("<svg/>").toString("base64") }, 400],
      [{ file: "not base64!" }, 400],
      [{ employeeId: 999 }, 404],
      [{ note: "two\nlines" }, 400],
    ])("refuses %j", async (body, status) => expect((await upload(body)).statusCode).toBe(status));
    it("has a limit of its own for each key", async () => {
      const strict = build({ UPLOAD_RATE_LIMIT_PER_MINUTE: "1" });
      const post = (k: string) =>
        inject(strict, { method: "POST", url: "/v1/receipts", headers: { authorization: `Bearer ${k}` }, payload: {} });
      expect([await post(key), await post(key), await post(otherKey)].map((r) => r.statusCode)).toEqual([400, 429, 400]);
    });
  });

  describe("approval", () => {
    it("refuses a receipt that is incomplete, and one that is not open", async () => {
      await photo();
      const { id } = await last();
      expect((await send("POST", `/v1/receipts/${id}/approve`, {})).statusCode).toBe(409);
      await work({ text: "nothing to see" });
      const res = await send("POST", `/v1/receipts/${id}/approve`, {});
      expect([res.statusCode, res.json()]).toEqual([409, { error: "Complete the receipt first", code: "incomplete" }]);
      expect((await detail(id)).lines).toEqual([]);
    });
    it("books once, whoever clicks first", async () => {
      const id = await ready();
      const results = await Promise.all(Array.from({ length: 5 }, () => send("POST", `/v1/receipts/${id}/approve`, {})));
      expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409, 409, 409, 409]);
      expect((await send("GET", "/v1/exports")).json()).toMatchObject({ pending: { entries: 1 } });
    });
    it("numbers entries without gaps when many are approved at once", async () => {
      const ids = [];
      for (let i = 0; i < 6; i++) ids.push(await ready({ supplier: `Shop ${i}` }));
      await Promise.all(ids.map((id) => send("POST", `/v1/receipts/${id}/approve`, {})));
      const { rows } = await pool.query<{ number: number }>("SELECT number FROM entries ORDER BY number");
      expect(rows.map((r) => r.number)).toEqual([1, 2, 3, 4, 5, 6]);
    });
    it("stops a second copy of a purchase, unless a person says it is another one", async () => {
      const first = await ready();
      const second = await ready({ supplier: "LE ZINC" });
      expect((await detail(second)).duplicates).toEqual([first]);
      const both = await Promise.all([first, second].map((id) => send("POST", `/v1/receipts/${id}/approve`, {})));
      expect(both.map((r) => r.statusCode)).toEqual([200, 409]);
      expect((await send("POST", `/v1/receipts/${second}/approve`, { allowDuplicate: true })).statusCode).toBe(200);
    });
    it("stops the older copy too, if it is corrected after the newer one was booked", async () => {
      const older = await ready({ supplier: "Le Zing" });
      const newer = await ready();
      expect((await send("POST", `/v1/receipts/${newer}/approve`, {})).statusCode).toBe(200);
      expect((await send("PUT", `/v1/receipts/${older}`, CORRECTION)).statusCode).toBe(200);
      expect((await detail(older)).duplicates).toEqual([newer]);
      expect((await send("POST", `/v1/receipts/${older}/approve`, {})).json()).toMatchObject({ code: "duplicate" });
    });
    it("no longer counts a rejected receipt as a copy", async () => {
      const first = await ready();
      await send("POST", `/v1/receipts/${first}/reject`, { reason: "Illisible" });
      expect((await detail(await ready())).duplicates).toEqual([]);
    });
    it("needs the company first", async () => {
      const id = await ready();
      await pool.query("DELETE FROM companies");
      expect((await send("POST", `/v1/receipts/${id}/approve`, {})).json()).toMatchObject({ code: "no_company" });
    });
    it("keeps the books as they were when the employee changes", async () => {
      const id = await ready();
      await send("POST", `/v1/receipts/${id}/approve`, {});
      await send("POST", "/v1/employees", { ...LEA, name: "Léa Roux", code: "ROUX" });
      await send("POST", "/v1/exports");
      expect((await send("GET", "/v1/exports/1/file")).body).toContain("MARTIN\tLéa Martin");
    });
    it("shows a booked receipt as the ledger holds it, also after the company is renamed", async () => {
      const id = await ready();
      const { lines } = (await send("POST", `/v1/receipts/${id}/approve`, {})).json() as Detail;
      expect(lines).toHaveLength(3);
      expect((await send("PUT", "/v1/company", { ...COMPANY, name: "Maison Petit", employeeAccount: "421000" })).statusCode).toBe(200);
      expect((await detail(id)).lines).toEqual(lines);
    });
    it("tells the employee why a receipt is refused", async () => {
      const id = await ready();
      await replies();
      expect((await send("POST", `/v1/receipts/${id}/reject`, { reason: "Dépense personnelle" })).json()).toMatchObject({
        status: "rejected",
        lines: [],
      });
      expect((await replies())[0]!.body).toBe("Votre reçu (Le Zinc, 110,00 €, 12/12/2026) a été refusé : Dépense personnelle");
      expect((await send("POST", `/v1/receipts/${id}/reject`, { reason: "x" })).statusCode).toBe(409);
    });
    it("puts each entry in one export, also when two people click", async () => {
      await send("POST", `/v1/receipts/${await ready()}/approve`, {});
      const both = await Promise.all([send("POST", "/v1/exports"), send("POST", "/v1/exports")]);
      expect(both.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    });
  });

  describe("validation", () => {
    it.each([
      [{ total: 12_000 }, "The VAT lines add up to 110.00 €, the total is 120.00 €"],
      [{ issuedOn: "2099-01-01" }, "The date is in the future"],
      [{ total: 0 }, "The total is missing"],
      [{ category: "yacht" }, "Invalid request"],
      [{ vat: [{ rate: 1960, base: 100, tax: 20 }] }, "Invalid request"],
      [{ supplier: "a\tb" }, "Invalid request"],
    ])("refuses the correction %j", async (change, error) => {
      const id = await ready();
      const res = await send("PUT", `/v1/receipts/${id}`, { ...CORRECTION, ...change });
      expect([res.statusCode, (res.json() as { error: string }).error]).toEqual([400, error]);
    });
    it("does not correct a booked receipt", async () => {
      const id = await ready();
      await send("POST", `/v1/receipts/${id}/approve`, {});
      expect((await send("PUT", `/v1/receipts/${id}`, CORRECTION)).statusCode).toBe(409);
    });
    it.each([{ siren: "900000002" }, { name: "SAS" }, { employeeAccount: "625000" }, { waPhoneNumberId: "abc" }])(
      "refuses the company %j",
      async (change) => expect((await send("PUT", "/v1/company", { ...COMPANY, ...change })).statusCode).toBe(400),
    );
    it("refuses a bad number, and a WhatsApp number or code that is taken", async () => {
      expect((await send("POST", "/v1/employees", { ...LEA, phone: "06 12 34 56 78" })).statusCode).toBe(400);
      expect((await send("POST", "/v1/employees", { ...LEA, phone: "+33 6 00 00 00 00" })).statusCode).toBe(409);
      expect((await send("PUT", "/v1/company", COMPANY, otherKey)).statusCode).toBe(409);
    });
    it("caps pages, and reads ids and JSON strictly", async () => {
      expect((await send("GET", "/v1/receipts?limit=101")).statusCode).toBe(400);
      expect((await send("GET", "/v1/receipts/abc")).statusCode).toBe(400);
      const bad = await inject(app, {
        method: "PUT",
        url: "/v1/company",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        payload: "{",
      });
      expect([bad.statusCode, bad.json()]).toEqual([400, { error: "Invalid JSON body" }]);
    });
    it("pages and filters the list", async () => {
      for (let i = 0; i < 3; i++) await photo();
      await work();
      await photo();
      expect((await list("?limit=2&offset=1")).receipts.map((r) => r.id)).toEqual([3, 2]);
      expect((await list("?status=review")).total).toBe(3);
    });
  });

  describe("access", () => {
    it.each([
      ["GET", "/v1/company"],
      ["GET", "/v1/employees"],
      ["GET", "/v1/categories"],
      ["GET", "/v1/receipts"],
      ["GET", "/v1/receipts/1/file"],
      ["POST", "/v1/receipts"],
      ["POST", "/v1/receipts/1/approve"],
      ["GET", "/v1/exports"],
      ["GET", "/v1/exports/1/file"],
    ] as const)("needs a key for %s %s", async (method, url) => {
      expect((await inject(app, { method, url })).statusCode).toBe(401);
      expect((await send(method, url, undefined, "rcpt_wrong")).statusCode).toBe(401);
    });
    it("shows nothing of one company to another", async () => {
      const id = await ready();
      await send("POST", `/v1/receipts/${id}/approve`, {});
      await send("POST", "/v1/exports");
      const other = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, body?: object) => send(method, url, body, otherKey);
      for (const [method, url, body] of [
        ["GET", `/v1/receipts/${id}`],
        ["GET", `/v1/receipts/${id}/file`],
        ["PUT", `/v1/receipts/${id}`, CORRECTION],
        ["POST", `/v1/receipts/${id}/approve`, {}],
        ["POST", `/v1/receipts/${id}/reject`, { reason: "x" }],
        ["GET", "/v1/exports/1/file"],
        ["DELETE", `/v1/employees/${lea}`],
        ["POST", "/v1/receipts", { employeeId: lea, file: JPEG.toString("base64") }],
        ["GET", "/v1/company"],
      ] as const)
        expect([url, (await other(method, url, body)).statusCode]).toEqual([url, 404]);
      expect((await other("GET", "/v1/receipts")).json()).toEqual({ receipts: [], total: 0 });
      expect((await other("GET", "/v1/employees")).json()).toEqual({ employees: [], total: 0 });
    });
    it("does not let a revoked key in", async () => {
      const raw = await new ApiKeyRepository(pool).create("old");
      await pool.query("UPDATE api_keys SET revoked_at = now() WHERE name = 'old'");
      expect((await send("GET", "/v1/receipts", undefined, raw)).statusCode).toBe(401);
    });
  });

  describe("operations", () => {
    it("reports ready, then not while it drains or without a database", async () => {
      expect((await inject(app, "/healthz")).statusCode).toBe(200);
      expect((await inject(app, "/readyz")).statusCode).toBe(200);
      expect(
        (
          await inject(
            build({}, () => true),
            "/readyz",
          )
        ).statusCode,
      ).toBe(503);
      const gone = new pg.Pool({ connectionString: "postgres://x:x@127.0.0.1:1/x", connectionTimeoutMillis: 500 });
      const down = build({}, () => false, gone);
      expect((await inject(down, "/readyz")).statusCode).toBe(503);
      const res = await inject(down, { url: "/v1/receipts", headers: { authorization: `Bearer ${key}` } });
      expect([res.statusCode, res.json()]).toEqual([500, { error: "Internal Server Error" }]);
      await gone.end();
    });
    it("sends request ids, CORS only for listed origins, and metrics per route", async () => {
      const res = await inject(app, { url: "/healthz", headers: { "x-request-id": "abc-1", origin: "https://evil.example" } });
      expect(res.headers["x-request-id"]).toBe("abc-1");
      expect(res.headers["access-control-allow-origin"]).toBeUndefined();
      const open = build({ CORS_ORIGINS: "https://app.example" });
      const allowed = await inject(open, { url: "/healthz", headers: { origin: "https://app.example" } });
      expect(allowed.headers["access-control-allow-origin"]).toBe("https://app.example");
      expect((await inject(app, "/metrics")).body).toContain('route="/webhooks/whatsapp"');
    });
    it("limits each address, but not Meta's signed messages", async () => {
      const strict = build({ RATE_LIMIT_PER_MINUTE: "1" });
      expect((await inject(strict, "/v1/company")).statusCode).toBe(401);
      expect((await inject(strict, "/v1/company")).statusCode).toBe(429);
      expect((await inject(strict, { method: "POST", url: "/webhooks/whatsapp", payload: {} })).statusCode).toBe(401);
    });
  });
});
