import { z } from "zod";

const Env = z.object({
  API_URL: z.string().url().default("http://localhost:3000"),
  /** The company's API key. Read only on the server: pages and server actions call the API, the browser never does. */
  WEB_API_KEY: z.string().min(1).optional(),
});
const env = () => Env.parse({ API_URL: process.env.API_URL || undefined, WEB_API_KEY: process.env.WEB_API_KEY || undefined });

export const Id = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const STATUSES = ["queued", "review", "approved", "rejected", "replaced"] as const;
const Status = z.enum(STATUSES);
export type Status = z.infer<typeof Status>;
const Vehicle = z.enum(["passenger", "utility"]);

const ReceiptSchema = z.object({
  id: z.number(),
  status: Status,
  problems: z.array(z.string()),
  readBy: z.enum(["claude", "ocr", "person"]).nullable(),
  note: z.string(),
  createdAt: z.string(),
  employee: z.string(),
  vehicle: Vehicle,
  fileType: z.string().nullable(),
  rejectReason: z.string().nullable(),
  duplicates: z.array(z.number()),
  entryNumber: z.number().nullable(),
  messageError: z.string().nullable(),
  kind: z.enum(["receipt", "card_slip"]),
  supplier: z.string().nullable(),
  issuedOn: z.string().nullable(),
  category: z.string().nullable(),
  total: z.number().nullable(),
  vat: z.array(z.object({ rate: z.number(), base: z.number(), tax: z.number() })),
  customer: z.string().nullable(),
});
export const ReceiptListSchema = z.object({ receipts: z.array(ReceiptSchema), total: z.number() });
const Reason = z.enum(["all", "no_vat", "card_slip", "excluded", "fuel", "write_name", "needs_invoice"]);
export type Reason = z.infer<typeof Reason>;
export const ReceiptDetailSchema = ReceiptSchema.extend({
  deduction: z.object({ vat: z.number(), reason: Reason, recoverable: z.number() }).nullable(),
  lines: z.array(z.object({ account: z.string(), accountName: z.string(), debit: z.number(), credit: z.number() })),
});
export type ReceiptDetail = z.infer<typeof ReceiptDetailSchema>;
export const CategoriesSchema = z.object({ categories: z.array(z.object({ id: z.string(), label: z.string(), account: z.string() })) });
export type CategoryOption = z.infer<typeof CategoriesSchema>["categories"][number];
export const UploadedSchema = z.object({ id: z.number(), alreadyUploaded: z.boolean() });

export const CompanySchema = z.object({
  name: z.string(),
  siren: z.string(),
  waPhoneNumberId: z.string().nullable(),
  employeeAccount: z.string(),
});
export type Company = z.infer<typeof CompanySchema>;
const EmployeeSchema = z.object({
  id: z.number(),
  name: z.string(),
  phone: z.string(),
  code: z.string(),
  vehicle: Vehicle,
  active: z.boolean(),
});
export type Employee = z.infer<typeof EmployeeSchema>;
export const EmployeesSchema = z.object({ employees: z.array(EmployeeSchema), total: z.number() });

const Sums = z.object({ entries: z.number(), total: z.number(), vat: z.number() });
export const ExportsSchema = z.object({
  pending: Sums,
  exports: z.array(Sums.extend({ id: z.number(), createdAt: z.string() })),
  total: z.number(),
});

const ErrorBody = z.object({
  error: z.string(),
  issues: z.object({ formErrors: z.array(z.string()), fieldErrors: z.record(z.string(), z.array(z.string())) }).optional(),
});

export class NotConfigured extends Error {}
export const configured = () => Boolean(env().WEB_API_KEY);

async function call(path: string, init: RequestInit, fetchImpl: typeof fetch): Promise<Response> {
  const { API_URL, WEB_API_KEY } = env();
  if (!WEB_API_KEY) throw new NotConfigured("WEB_API_KEY is not set");
  return fetchImpl(new URL(path, API_URL), {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
    headers: { authorization: `Bearer ${WEB_API_KEY}`, "content-type": "application/json", ...init.headers },
  });
}

/** A file from the API, for route handlers that pass it on: the browser never holds the API key. */
export const apiFile = (path: string, fetchImpl: typeof fetch = fetch) => call(path, {}, fetchImpl);

/** Server-side GET validated against the contract above, so API drift fails here, not as a broken page. Null on 404. */
export async function apiGet<T>(path: string, schema: z.ZodType<T>, fetchImpl: typeof fetch = fetch): Promise<T | null> {
  const res = await call(path, {}, fetchImpl);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`API ${res.status} for ${path}`);
  return schema.parse(await res.json());
}

type Written = { ok: true; data: unknown } | { ok: false; error: string };
export const apiPost = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("POST", path, body, fetchImpl);
export const apiPut = (path: string, body: unknown, fetchImpl: typeof fetch = fetch) => send("PUT", path, body, fetchImpl);
export const apiDelete = (path: string, fetchImpl: typeof fetch = fetch) => send("DELETE", path, undefined, fetchImpl);

/** A write for server actions. A 4xx comes back as its message so the form can show it; 5xx throws. */
async function send(method: "POST" | "PUT" | "DELETE", path: string, body: unknown, fetchImpl: typeof fetch): Promise<Written> {
  const res = await call(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, fetchImpl);
  if (res.ok) return { ok: true, data: res.status === 204 ? null : await res.json() };
  if (res.status >= 500) throw new Error(`API ${res.status} for ${path}`);
  const parsed = ErrorBody.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, error: `Request failed (${res.status})` };
  // A validation 400 names the fields at fault, e.g. "siren: Invalid".
  const { error, issues } = parsed.data;
  const details = [...(issues?.formErrors ?? []), ...Object.entries(issues?.fieldErrors ?? {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`)];
  return { ok: false, error: details.length ? details.join("; ") : error };
}
