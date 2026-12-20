// Plays the part of Meta and of an employee's phone, to try the whole flow without a WhatsApp account:
//   node demo/whatsapp.ts <photo|-> [caption] [--reply <message id>]
// It signs and posts the webhook, serves the photo when the worker asks for it, and prints the answer the employee gets.
// Start the stack with docker-compose.demo.yml, which points the worker at this script.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

const {
  API_URL = "http://localhost:3000",
  WHATSAPP_APP_SECRET = "demo-secret",
  PORT = "3799",
  FROM = "33612345678",
  TO = "100200300",
} = process.env;
const args = process.argv.slice(2);
const at = args.indexOf("--reply");
const replyTo = at >= 0 ? args.splice(at, 2)[1] : undefined;
const [photo, caption] = args;
if (!photo) throw new Error("usage: node demo/whatsapp.ts <photo|-> [caption] [--reply <message id>]");
const file = photo === "-" ? null : readFileSync(photo);

const server = createServer((req, res) => {
  const json = (body: object) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url?.endsWith("/media-1"))
    return json({ url: `http://${req.headers.host}/photo`, mime_type: "image/jpeg", file_size: file?.length });
  if (req.url === "/photo") return void res.writeHead(200, { "content-type": "image/jpeg" }).end(file);
  let body = "";
  req.on("data", (c: Buffer) => (body += c.toString()));
  req.on("end", () => {
    const id = `wamid.${randomUUID()}`;
    json({ messages: [{ id }] });
    console.log(`\nReceipt Ledger: ${(JSON.parse(body) as { text: { body: string } }).text.body}\n  (message ${id})`);
    clearTimeout(timeout);
    server.close();
  });
});
const timeout = setTimeout(() => {
  console.error("no answer within 60 seconds");
  process.exit(1);
}, 60_000);
await new Promise<void>((done) => server.listen(Number(PORT), done));

const media = { id: "media-1", mime_type: "image/jpeg", ...(caption ? { caption } : {}) };
const message = {
  id: `wamid.${randomUUID()}`,
  from: FROM,
  timestamp: String(Math.floor(Date.now() / 1000)),
  ...(file ? { type: "image", image: media } : { type: "text", text: { body: caption } }),
  ...(replyTo ? { context: { id: replyTo } } : {}),
};
const payload = JSON.stringify({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "1",
      changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: TO }, messages: [message] } }],
    },
  ],
});
console.log(`Employee: ${[file && `[${path.basename(photo)}]`, caption].filter(Boolean).join(" ")}`);
const res = await fetch(`${API_URL}/webhooks/whatsapp`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-hub-signature-256": `sha256=${createHmac("sha256", WHATSAPP_APP_SECRET).update(payload).digest("hex")}`,
  },
  body: payload,
});
const answer = await res.text();
if (!res.ok || answer.includes("unknown")) {
  console.error(`webhook answered ${res.status}: ${answer}`);
  process.exit(1);
}
