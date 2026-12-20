import { Worker } from "node:worker_threads";

export class PdfError extends Error {}

/** The compiled file in production, the source file in tests. */
const THREAD = new URL(import.meta.url.endsWith(".ts") ? "./pdf-thread.ts" : "./pdf-thread.js", import.meta.url);

export function pdfText(pdf: Buffer, { timeoutMs = 15_000, maxPages = 20, maxChars = 50_000 } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const thread = new Worker(THREAD, {
      workerData: { pdf: new Uint8Array(pdf), maxPages, maxChars },
      resourceLimits: { maxOldGenerationSizeMb: 256 },
      // Nothing that a file makes the parser do can read the database password or the API key.
      env: {},
    });
    const done = (fn: () => void) => {
      clearTimeout(timer);
      void thread.terminate();
      fn();
    };
    const timer = setTimeout(() => done(() => reject(new PdfError("The PDF took too long to read"))), timeoutMs);
    thread.once("message", (text: string) => done(() => resolve(text)));
    thread.once("error", (err: Error) =>
      done(() => reject(new PdfError(err.name === "PasswordException" ? "The PDF has a password" : "The PDF is damaged or too large"))),
    );
    thread.once("exit", () => done(() => reject(new PdfError("The PDF could not be read"))));
  });
}
