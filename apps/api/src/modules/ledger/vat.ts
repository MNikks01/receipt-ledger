import { CATEGORIES, vatTotal, type CompleteReading } from "../receipts/reading.js";

export type Vehicle = "passenger" | "utility";
export type Reason = "all" | "no_vat" | "card_slip" | "excluded" | "fuel" | "write_name" | "needs_invoice";
export interface Deduction {
  /** Cents of VAT to deduct. The rest is part of the expense. */
  vat: number;
  reason: Reason;
  /** What could still be deducted if the employee fixes the receipt. */
  recoverable: number;
}

const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(sas|sasu|sarl|eurl|sa|sci|snc)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
/** True if the text names the company, whatever the accents, the case and the legal form. */
export const names = (text: string | null, company: string) =>
  text !== null && plain(company) !== "" && ` ${plain(text)} `.includes(` ${plain(company)} `);

/** Up to this amount before tax, a restaurant bill is valid if the customer writes the company's name on it. Tolls and parking have no limit. */
const SMALL_BILL = 15_000;

/**
 * How much of the VAT on an employee's receipt the company can deduct. A receipt that does not name the company gives nothing:
 * the rule stays on the safe side, and the employee is told while the receipt can still be fixed.
 */
export function deduct(r: CompleteReading, company: string, vehicle: Vehicle): Deduction {
  const tax = vatTotal(r.vat);
  const nothing = (reason: Reason, recoverable = 0): Deduction => ({ vat: 0, reason, recoverable });
  const rule = CATEGORIES[r.category].vat;
  if (rule === "none") return nothing("excluded");
  if (r.kind === "card_slip") return nothing("card_slip");
  if (tax === 0) return nothing("no_vat");
  const partial = rule === "fuel" && vehicle === "passenger";
  const deductible = partial ? Math.round(tax * 0.8) : tax;
  if (!names(r.customer, company)) {
    const bySelf = rule === "self" && (r.category === "toll" || r.category === "parking" || r.total - tax <= SMALL_BILL);
    return nothing(bySelf ? "write_name" : "needs_invoice", deductible);
  }
  return { vat: deductible, reason: partial ? "fuel" : "all", recoverable: 0 };
}
