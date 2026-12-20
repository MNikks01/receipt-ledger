"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { apiDelete, apiPost, apiPut, Id, UploadedSchema } from "@/lib/api";
import { toCents } from "@/lib/format";

export type FormState = { error: string | null; done?: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const all = (form: FormData, name: string) => form.getAll(name).map((v) => (typeof v === "string" ? v.trim() : ""));
const fail = (error: string): FormState => ({ error });
const refresh = () => revalidatePath("/", "layout");

export async function uploadReceipt(_prev: FormState, form: FormData): Promise<FormState> {
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return fail("Choose a photo or a PDF");
  if (file.size > 5_000_000) return fail("The file is larger than 5 MB");
  const res = await apiPost("/v1/receipts", {
    employeeId: Number(field(form, "employeeId")),
    file: Buffer.from(await file.arrayBuffer()).toString("base64"),
    note: field(form, "note"),
  });
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: UploadedSchema.parse(res.data).alreadyUploaded ? "Already uploaded" : "Receipt added" };
}

export async function correctReceipt(_prev: FormState, form: FormData): Promise<FormState> {
  const id = Id.parse(form.get("id"));
  const [bases, taxes] = [all(form, "base"), all(form, "tax")];
  const lines = all(form, "rate").map((rate, i) => ({ rate: Number(rate), base: bases[i] ?? "", tax: taxes[i] ?? "" }));
  const vat = lines.filter((l) => l.base || l.tax).map((l) => ({ rate: l.rate, base: toCents(l.base), tax: toCents(l.tax) }));
  const total = toCents(field(form, "total"));
  if (total === null || vat.some((l) => l.base === null || l.tax === null)) return fail("Write amounts as numbers, such as 81.60");
  const res = await apiPut(`/v1/receipts/${id}`, {
    kind: field(form, "kind"),
    supplier: field(form, "supplier"),
    issuedOn: field(form, "issuedOn"),
    category: field(form, "category"),
    total,
    vat,
    customer: field(form, "customer") || null,
  });
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: "Saved" };
}

export async function approveReceipt(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost(`/v1/receipts/${Id.parse(form.get("id"))}/approve`, { allowDuplicate: form.get("allowDuplicate") === "on" });
  if (!res.ok) return fail(res.error);
  refresh();
  redirect("/");
}

export async function rejectReceipt(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost(`/v1/receipts/${Id.parse(form.get("id"))}/reject`, { reason: field(form, "reason") });
  if (!res.ok) return fail(res.error);
  refresh();
  redirect("/");
}

export async function createExport(): Promise<FormState> {
  const res = await apiPost("/v1/exports", {});
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: "Exported" };
}

export async function saveCompany(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPut("/v1/company", {
    name: field(form, "name"),
    siren: field(form, "siren"),
    waPhoneNumberId: field(form, "waPhoneNumberId") || null,
    employeeAccount: field(form, "employeeAccount"),
  });
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: "Saved" };
}

export async function saveEmployee(_prev: FormState, form: FormData): Promise<FormState> {
  const names = ["name", "phone", "code", "vehicle"];
  const res = await apiPost("/v1/employees", Object.fromEntries(names.map((n) => [n, field(form, n)])));
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: "Saved" };
}

export async function deactivateEmployee(form: FormData): Promise<void> {
  await apiDelete(`/v1/employees/${Id.parse(form.get("id"))}`);
  refresh();
}
