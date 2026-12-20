export const MAX_FILE = 5_000_000;
export type FileType = "image/jpeg" | "image/png" | "image/webp" | "application/pdf";

/** The type from the first bytes. What the sender claims is ignored, because the file is shown in a browser later. */
export function fileType(b: Buffer): FileType | null {
  if (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return b.subarray(0, 5).toString("latin1") === "%PDF-" ? "application/pdf" : null;
}
