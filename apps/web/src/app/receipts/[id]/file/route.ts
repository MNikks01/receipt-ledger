import { apiFile, configured, Id } from "@/lib/api";

const VIEWABLE = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);

/** Streams a receipt from the API, so the browser never holds the API key. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Id.safeParse((await params).id);
  if (!configured() || !id.success) return new Response("Not found", { status: 404 });
  const res = await apiFile(`/v1/receipts/${id.data}/file`);
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !VIEWABLE.has(type)) return new Response("Not found", { status: res.status >= 500 ? 502 : 404 });
  return new Response(res.body, {
    headers: { "content-type": type, "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
  });
}
