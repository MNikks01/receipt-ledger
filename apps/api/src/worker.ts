import { createServer } from "node:http";
import pino from "pino";
import { loadConfig } from "./config.js";
import { initErrorTracking } from "./lib/errors.js";
import { closeServer, installShutdown } from "./lib/lifecycle.js";
import { createMetrics } from "./lib/metrics.js";
import { migrate } from "./lib/migrate.js";
import { createPool } from "./lib/pool.js";
import { ClaudeLlm, noLlm } from "./modules/llm/claude.js";
import { ocrText } from "./modules/receipts/ocr.js";
import { pdfText } from "./modules/receipts/pdf.js";
import { ReceiptRepository } from "./modules/receipts/repository.js";
import { runReceipt } from "./modules/receipts/run.js";
import { CloudWhatsApp, noWhatsApp } from "./modules/whatsapp/client.js";
import { OutboxRepository } from "./modules/whatsapp/outbox.js";
import { sendMessage } from "./modules/whatsapp/sender.js";

const config = loadConfig();
const log = pino({ level: config.LOG_LEVEL });
initErrorTracking({ dsn: config.SENTRY_DSN, environment: config.APP_ENV, release: config.GIT_SHA });
const pool = createPool(config, log, "receipt-ledger-worker");
await migrate(pool);
const metrics = createMetrics();
const stop = new AbortController();
const receipts = new ReceiptRepository(pool);
const outbox = new OutboxRepository(pool);
const llm = config.ANTHROPIC_API_KEY
  ? new ClaudeLlm(config.ANTHROPIC_API_KEY, config.MODEL, config.LLM_TIMEOUT_MS, config.ANTHROPIC_BASE_URL)
  : noLlm;
if (!llm.enabled) log.warn("ANTHROPIC_API_KEY is not set: receipts are read with OCR");
const whatsapp = config.WHATSAPP_TOKEN
  ? new CloudWhatsApp(config.WHATSAPP_TOKEN, {
      apiVersion: config.WHATSAPP_API_VERSION,
      timeoutMs: config.WHATSAPP_TIMEOUT_MS,
      ...(config.WHATSAPP_BASE_URL ? { baseUrl: config.WHATSAPP_BASE_URL } : {}),
    })
  : noWhatsApp;
if (!whatsapp.enabled) log.warn("WHATSAPP_TOKEN is not set: photos cannot be downloaded and replies are not sent");
const deps = {
  repo: receipts,
  outbox,
  llm,
  whatsapp,
  ocr: ocrText,
  pdfText,
  metrics,
  log,
  maxAttempts: config.JOB_MAX_ATTEMPTS,
  signal: stop.signal,
};
// A lease outlives the slowest receipt: the download, a model call with the SDK's 2 retries, then OCR. It can run twice, but is stored once.
const leaseMs = config.LLM_TIMEOUT_MS * 3 + config.WHATSAPP_TIMEOUT_MS * 2 + 90_000;

let lastLoop = Date.now();

const health = createServer((req, res) => {
  void (async () => {
    if (req.url === "/metrics") {
      res.writeHead(200, { "content-type": metrics.registry.contentType }).end(await metrics.registry.metrics());
      return;
    }
    if (req.url !== "/healthz") return void res.writeHead(404).end();
    // Unhealthy if the loop has not polled for a minute (or 20 poll intervals, if longer).
    const stalled = Date.now() - lastLoop > Math.max(60_000, config.POLL_INTERVAL_MS * 20);
    res.writeHead(stalled ? 503 : 200, { "content-type": "application/json" }).end(JSON.stringify({ status: stalled ? "stalled" : "ok" }));
  })();
});
health.listen(config.WORKER_PORT, config.HOST);

const inFlight = new Set<Promise<void>>();
let loopDone: Promise<void> = Promise.resolve();
installShutdown(log, config.SHUTDOWN_TIMEOUT_MS, [
  // Stop claiming and interrupt in-flight jobs; each puts itself back in the queue. Then release resources.
  async () => {
    stop.abort();
    await loopDone;
    await Promise.allSettled(inFlight);
  },
  () => closeServer(health),
  () => pool.end(),
]);

function start(p: Promise<void>, what: object) {
  const tracked = p
    .catch((err: unknown) => log.error({ err, ...what }, "job failed to record; it will be retried after its lease"))
    .finally(() => {
      inFlight.delete(tracked);
      wake(); // a slot is free: claim the next job now rather than at the next poll
    });
  inFlight.add(tracked);
}

let wake = () => {};
let lastBacklog = 0;

async function tick() {
  // Replies first and all at once: they are quick, and an employee is waiting.
  const messages = await outbox.claim(10, config.WHATSAPP_TIMEOUT_MS + 30_000);
  await Promise.all(messages.map((m) => sendMessage(m, deps).catch((err: unknown) => log.error({ err, outboxId: m.id }, "reply failed"))));
  const free = config.WORKER_CONCURRENCY - inFlight.size;
  const jobs = free > 0 ? await receipts.claim(free, leaseMs) : [];
  for (const j of jobs) start(runReceipt(j, deps), { receiptId: j.id });
  // Queue counts run once per poll interval, not once per claim.
  if (Date.now() - lastBacklog >= config.POLL_INTERVAL_MS) {
    lastBacklog = Date.now();
    metrics.queueBacklog.set({ queue: "receipts" }, await receipts.backlog());
    metrics.queueBacklog.set({ queue: "replies" }, await outbox.backlog());
  }
  return jobs.length + messages.length;
}

async function loop() {
  while (!stop.signal.aborted) {
    let claimed = 0;
    try {
      claimed = await tick();
    } catch (err) {
      log.error({ err }, "worker tick failed");
    }
    lastLoop = Date.now();
    metrics.workerLastLoop.set(lastLoop / 1000);
    // Poll again straight away while there is work and spare capacity.
    if (claimed > 0 && inFlight.size < config.WORKER_CONCURRENCY) continue;
    // Sleep until the poll interval passes, a job finishes, or shutdown starts.
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop.signal.removeEventListener("abort", done);
        wake = () => {};
        resolve();
      };
      const timer = setTimeout(done, config.POLL_INTERVAL_MS);
      stop.signal.addEventListener("abort", done);
      wake = done;
    });
  }
}

loopDone = loop();
await loopDone;
