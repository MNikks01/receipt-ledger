import { createHash } from "node:crypto";
import { todayInParis } from "../../lib/dates.js";
import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import { deduct } from "../ledger/vat.js";
import { LlmError, type Llm } from "../llm/claude.js";
import { SendError, type WhatsApp } from "../whatsapp/client.js";
import { receivedText, unreadableText } from "../whatsapp/texts.js";
import { fileType, MAX_FILE, type FileType } from "./files.js";
import { OcrError } from "./ocr.js";
import { parseReceipt } from "./parse.js";
import { PdfError } from "./pdf.js";
import { isComplete, problemsOf, type Reading } from "./reading.js";
import type { Outcome, ReadBy, ReceiptJob, ReceiptRepository } from "./repository.js";

export interface RunDeps {
  repo: Pick<ReceiptRepository, "finish" | "retry">;
  llm: Llm;
  whatsapp: Pick<WhatsApp, "media">;
  /** Text of a photo and of a PDF, read on this machine. */
  ocr: (image: Buffer) => Promise<string>;
  pdfText: (pdf: Buffer) => Promise<string>;
  metrics: Metrics;
  log: { warn(o: object, msg: string): void };
  maxAttempts: number;
  signal?: AbortSignal;
  random?: () => number;
  today?: () => string;
}

const NOTHING: Reading = { kind: "receipt", supplier: null, issuedOn: null, category: null, total: null, vat: [], customer: null };

async function fetchFile(job: ReceiptJob, deps: RunDeps): Promise<{ data: Buffer; type: FileType } | string> {
  if (job.file && job.fileType) return { data: job.file, type: job.fileType };
  if (!job.mediaId) return "The file is gone";
  try {
    const { data } = await deps.metrics.track(
      "whatsapp",
      () => deps.whatsapp.media(job.mediaId!, MAX_FILE),
      (err) => err instanceof SendError && !err.retryable,
    );
    const type = fileType(data);
    return type ? { data, type } : "The file is not a photo or a PDF";
  } catch (err) {
    if (!(err instanceof SendError)) throw err;
    if (err.retryable && job.attempts < deps.maxAttempts) throw err;
    return `The photo could not be downloaded: ${err.message}`;
  }
}

async function read(file: { data: Buffer; type: FileType }, job: ReceiptJob, deps: RunDeps) {
  const result = (reading: Reading, readBy: ReadBy | null, extra: string[] = []) => ({ reading, readBy, extra });
  if (deps.llm.enabled) {
    try {
      const { foreign, other, ...reading } = await deps.metrics.track("anthropic", () => deps.llm.readReceipt(file, job.note, deps.signal));
      deps.metrics.llmCalls.inc({ status: "ok" });
      if (other) return result(NOTHING, "claude", ["This does not look like a receipt"]);
      return result(reading, "claude", foreign ? [`The receipt is in ${foreign}: enter the amounts in euros`] : []);
    } catch (err) {
      deps.metrics.llmCalls.inc({ status: "failed" });
      if (err instanceof LlmError && err.retryable && job.attempts < deps.maxAttempts) throw err;
      deps.log.warn({ err, receiptId: job.id }, "Claude failed: reading with OCR");
    }
  }
  try {
    const text = await (file.type === "application/pdf" ? deps.pdfText(file.data) : deps.ocr(file.data));
    const { reading, problems } = parseReceipt(text, { note: job.note, company: job.company ?? "" });
    return result(reading, "ocr", problems);
  } catch (err) {
    if (err instanceof OcrError || err instanceof PdfError) return result(NOTHING, null, [err.message]);
    throw err;
  }
}

async function outcomeOf(job: ReceiptJob, deps: RunDeps): Promise<Outcome> {
  const unread = (problem: string, file: Outcome["file"] = null): Outcome => ({
    problems: [problem],
    readBy: null,
    reading: NOTHING,
    file,
    reply: unreadableText,
  });
  // A job that keeps dying, for example by taking the process down, must not be tried forever.
  if (job.attempts > deps.maxAttempts) return unread("The receipt could not be read after several tries");
  const file = await fetchFile(job, deps);
  if (typeof file === "string") return unread(file);
  const { reading, readBy, extra } = await read(file, job, deps);
  const problems = [...extra, ...problemsOf(reading, (deps.today ?? todayInParis)())];
  const deduction = !problems.length && job.company && isComplete(reading) ? deduct(reading, job.company, job.vehicle) : null;
  return {
    problems,
    readBy,
    reading,
    file: { ...file, hash: createHash("sha256").update(file.data).digest("hex") },
    reply: receivedText(reading, deduction, job.company ?? ""),
  };
}

export async function runReceipt(job: ReceiptJob, deps: RunDeps): Promise<void> {
  let outcome: Outcome;
  try {
    outcome = await outcomeOf(job, deps);
  } catch (err) {
    const stopping = deps.signal?.aborted ?? false;
    deps.log.warn({ err, receiptId: job.id, attempt: job.attempts }, stopping ? "stopped, back in the queue" : "will retry");
    await deps.repo.retry(job, stopping ? 0 : backoffMs(job.attempts, deps.random));
    return;
  }
  if (await deps.repo.finish(job, outcome))
    deps.metrics.receipts.inc({ status: outcome.problems.length ? "incomplete" : "complete", by: outcome.readBy ?? "none" });
}
