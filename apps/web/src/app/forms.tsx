"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import type { CategoryOption, Company, Employee, ReceiptDetail } from "@/lib/api";
import { box, button, input, quiet } from "@/lib/styles";
import {
  approveReceipt,
  correctReceipt,
  createExport,
  rejectReceipt,
  saveCompany,
  saveEmployee,
  uploadReceipt,
  type FormState,
} from "./actions";

const initial: FormState = { error: null };
const wide = `${input} w-full`;
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);
const Submit = ({
  pending,
  state,
  look = button,
  children,
}: {
  pending: boolean;
  state: FormState;
  look?: string;
  children: ReactNode;
}) => (
  <div className="flex flex-wrap items-center gap-3">
    <button disabled={pending} className={look}>
      {pending ? "Working…" : children}
    </button>
    <p role="status" className="min-w-0 text-sm break-words">
      {state.done ? <span className="text-emerald-700 dark:text-emerald-400">{state.done}. </span> : null}
      {state.error ? <span className="text-red-700 dark:text-red-400">{state.error}</span> : null}
    </p>
  </div>
);
// React resets a form once its action returns, so what was typed is kept here in case the action was refused.
const useText = (first: string | number | null | undefined) => {
  const [value, set] = useState(String(first ?? ""));
  return { value, onChange: (e: { target: { value: string } }) => set(e.target.value) };
};

/** Reloads the server-rendered page on an interval, so a receipt that has been read shows up by itself. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function UploadForm({ employees }: { employees: Employee[] }) {
  const [state, action, pending] = useActionState(uploadReceipt, initial);
  const employee = useText(employees[0]?.id);
  const note = useText("");
  return (
    <form action={action} className={box}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field name="Photo or PDF">
          <input type="file" name="file" accept="image/jpeg,image/png,image/webp,application/pdf" required className={wide} />
        </Field>
        <Field name="Employee">
          <select name="employeeId" className={wide} {...employee}>
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name}
              </option>
            ))}
          </select>
        </Field>
        <Field name="Note">
          <input name="note" maxLength={500} className={wide} {...note} />
        </Field>
      </div>
      <Submit pending={pending} state={state}>
        Add receipt
      </Submit>
    </form>
  );
}

const major = (cents: number | null | undefined) => (cents === null || cents === undefined ? "" : (cents / 100).toFixed(2));
const RATES = [2000, 1000, 550, 210, 0];
type VatText = { rate: string; base: string; tax: string };
const noLine: VatText = { rate: "2000", base: "", tax: "" };

export function ReceiptForm({ receipt, categories }: { receipt: ReceiptDetail; categories: CategoryOption[] }) {
  const [state, action, pending] = useActionState(correctReceipt, initial);
  const supplier = useText(receipt.supplier);
  const issuedOn = useText(receipt.issuedOn);
  const category = useText(receipt.category);
  const kind = useText(receipt.kind);
  const total = useText(major(receipt.total));
  const customer = useText(receipt.customer);
  const read = receipt.vat.map((l) => ({ rate: String(l.rate), base: major(l.base), tax: major(l.tax) }));
  const [vat, setVat] = useState<VatText[]>(read.length ? read : [noLine]);
  const change = (i: number, part: Partial<VatText>) => setVat(vat.map((l, n) => (n === i ? { ...l, ...part } : l)));
  return (
    <form action={action} className={box}>
      <input type="hidden" name="id" value={receipt.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="Supplier">
          <input name="supplier" required maxLength={120} className={wide} {...supplier} />
        </Field>
        <Field name="Date">
          <input type="date" name="issuedOn" required className={wide} {...issuedOn} />
        </Field>
        <Field name="Kind of expense">
          <select name="category" required className={wide} {...category}>
            <option value="">Choose</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>
        <Field name="Document">
          <select name="kind" className={wide} {...kind}>
            <option value="receipt">Receipt or invoice</option>
            <option value="card_slip">Card slip only</option>
          </select>
        </Field>
        <Field name="Total paid (€)">
          <input name="total" required inputMode="decimal" className={wide} {...total} />
        </Field>
        <Field name="Customer named on it">
          <input name="customer" maxLength={120} className={wide} {...customer} />
        </Field>
      </div>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm">VAT, one line per rate</legend>
        {vat.map((l, i) => (
          <div key={i} className="grid grid-cols-3 gap-3">
            <select
              aria-label={`Rate ${i + 1}`}
              name="rate"
              className={wide}
              value={l.rate}
              onChange={(e) => change(i, { rate: e.target.value })}
            >
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r / 100}%
                </option>
              ))}
            </select>
            <input
              aria-label={`Before VAT ${i + 1}`}
              placeholder="Before VAT"
              name="base"
              inputMode="decimal"
              className={wide}
              value={l.base}
              onChange={(e) => change(i, { base: e.target.value })}
            />
            <input
              aria-label={`VAT ${i + 1}`}
              placeholder="VAT"
              name="tax"
              inputMode="decimal"
              className={wide}
              value={l.tax}
              onChange={(e) => change(i, { tax: e.target.value })}
            />
          </div>
        ))}
        {vat.length < 6 ? (
          <button type="button" className={quiet} onClick={() => setVat([...vat, noLine])}>
            Add a rate
          </button>
        ) : null}
      </fieldset>
      <Submit pending={pending} state={state} look={quiet}>
        Save changes
      </Submit>
    </form>
  );
}

export function ApproveForm({ id, duplicate }: { id: number; duplicate: boolean }) {
  const [state, action, pending] = useActionState(approveReceipt, initial);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={id} />
      {duplicate ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="allowDuplicate" required />
          This is a separate purchase, not a copy
        </label>
      ) : null}
      <Submit pending={pending} state={state}>
        Approve and book
      </Submit>
    </form>
  );
}

export function RejectForm({ id }: { id: number }) {
  const [state, action, pending] = useActionState(rejectReceipt, initial);
  const reason = useText("");
  return (
    <details className="text-sm">
      <summary className="cursor-pointer">Reject this receipt</summary>
      <form action={action} className="space-y-3 pt-2">
        <input type="hidden" name="id" value={id} />
        <Field name="Reason. An employee who used WhatsApp gets it there">
          <input name="reason" required maxLength={300} className={wide} {...reason} />
        </Field>
        <Submit pending={pending} state={state} look={quiet}>
          Reject
        </Submit>
      </form>
    </details>
  );
}

export function ExportForm() {
  const [state, action, pending] = useActionState(createExport, initial);
  return (
    <form action={action}>
      <Submit pending={pending} state={state}>
        Export new entries
      </Submit>
    </form>
  );
}

export function CompanyForm({ company }: { company: Company | null }) {
  const [state, action, pending] = useActionState(saveCompany, initial);
  const name = useText(company?.name);
  const siren = useText(company?.siren);
  const account = useText(company?.employeeAccount ?? "467000");
  const phone = useText(company?.waPhoneNumberId);
  return (
    <form action={action} className={box}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field name="Name, as receipts should show it">
          <input name="name" required maxLength={120} className={wide} {...name} />
        </Field>
        <Field name="SIREN">
          <input name="siren" required maxLength={20} inputMode="numeric" className={wide} {...siren} />
        </Field>
        <Field name="Account for money owed to employees">
          <input name="employeeAccount" required maxLength={6} inputMode="numeric" className={wide} {...account} />
        </Field>
        <Field name="WhatsApp phone number ID (from Meta)">
          <input name="waPhoneNumberId" maxLength={30} inputMode="numeric" className={wide} {...phone} />
        </Field>
      </div>
      <Submit pending={pending} state={state}>
        Save company
      </Submit>
    </form>
  );
}

export function EmployeeForm() {
  const [state, action, pending] = useActionState(saveEmployee, initial);
  const name = useText("");
  const phone = useText("");
  const code = useText("");
  const vehicle = useText("passenger");
  return (
    <form action={action} className={box}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field name="Full name">
          <input name="name" required maxLength={120} className={wide} {...name} />
        </Field>
        <Field name="WhatsApp number">
          <input name="phone" type="tel" required maxLength={30} placeholder="+33 6 …" className={wide} {...phone} />
        </Field>
        <Field name="Auxiliary account code">
          <input name="code" required maxLength={17} className={`${wide} uppercase`} {...code} />
        </Field>
        <Field name="Vehicle, for fuel VAT">
          <select name="vehicle" className={wide} {...vehicle}>
            <option value="passenger">Passenger car (80%)</option>
            <option value="utility">Utility vehicle (100%)</option>
          </select>
        </Field>
      </div>
      <Submit pending={pending} state={state}>
        Save employee
      </Submit>
    </form>
  );
}
