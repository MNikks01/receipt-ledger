import { apiFile, configured, Id } from "@/lib/api";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = Id.safeParse((await params).id);
  if (!configured() || !id.success) return new Response("Not found", { status: 404 });
  const res = await apiFile(`/v1/exports/${id.data}/file`);
  if (!res.ok) return new Response("Not found", { status: res.status >= 500 ? 502 : 404 });
  return new Response(res.body, {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "content-disposition": res.headers.get("content-disposition") ?? "attachment",
      "cache-control": "private, no-store",
    },
  });
}
