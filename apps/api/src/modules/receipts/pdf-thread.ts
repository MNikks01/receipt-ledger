import { parentPort, workerData } from "node:worker_threads";
import { getDocumentProxy } from "unpdf";

/** Runs in its own thread: a PDF is untrusted input to a large parser, so it gets a time limit, a memory limit and nothing else. */
const { pdf, maxPages, maxChars } = workerData as { pdf: Uint8Array; maxPages: number; maxChars: number };
const document = await getDocumentProxy(pdf, { verbosity: 0 });
const lines: string[] = [];
let size = 0;
for (let n = 1; n <= Math.min(document.numPages, maxPages) && size < maxChars; n++) {
  const { items } = await (await document.getPage(n)).getTextContent();
  // A table row is often drawn as separate pieces, so pieces at the same height become one line, from left to right.
  const rows: { y: number; pieces: { x: number; text: string }[] }[] = [];
  for (const item of items) {
    if (!("str" in item) || item.str.trim() === "") continue;
    const [x, y] = [Number(item.transform[4]), Number(item.transform[5])];
    const row = rows.find((r) => Math.abs(r.y - y) < 3);
    if (row) row.pieces.push({ x, text: item.str });
    else rows.push({ y, pieces: [{ x, text: item.str }] });
  }
  for (const row of rows.sort((a, b) => b.y - a.y)) {
    const text = row.pieces
      .sort((a, b) => a.x - b.x)
      .map((p) => p.text.trim())
      .join(" ");
    lines.push(text);
    size += text.length;
  }
  lines.push("");
}
parentPort?.postMessage(lines.join("\n").replaceAll("\0", "").slice(0, maxChars).trim());
