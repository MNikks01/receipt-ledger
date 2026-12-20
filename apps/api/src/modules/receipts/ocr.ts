import { createRequire } from "node:module";
import path from "node:path";
import { createWorker, OEM } from "tesseract.js";

/** The French model ships in node_modules, so nothing is downloaded at run time and no photo leaves this machine. */
const MODEL = path.join(path.dirname(createRequire(import.meta.url).resolve("@tesseract.js-data/fra/package.json")), "4.0.0_best_int");

export class OcrError extends Error {}

/** Text of a photo, read in a thread of its own that ends with the call: a hostile image cannot outlive its time limit. */
export async function ocrText(image: Buffer, timeoutMs = 60_000): Promise<string> {
  let timer: NodeJS.Timeout | undefined;
  let ended = false;
  let failed = (_err: Error) => {};
  const stopped = new Promise<never>((_, reject) => {
    failed = reject;
    timer = setTimeout(() => reject(new OcrError("The photo took too long to read")), timeoutMs);
  });
  const reading = createWorker("fra", OEM.LSTM_ONLY, {
    langPath: MODEL,
    cacheMethod: "none",
    errorHandler: () => failed(new OcrError("The photo could not be read")),
  });
  try {
    // A job given to a thread that was already stopped fails outside any promise here, and that would take the process down.
    return await Promise.race([stopped, reading.then((w) => (ended ? stopped : w.recognize(image).then((r) => r.data.text)))]);
  } catch (err) {
    throw err instanceof OcrError ? err : new OcrError("The photo could not be read");
  } finally {
    ended = true;
    clearTimeout(timer);
    void reading.then((w) => w.terminate()).catch(() => {});
  }
}
