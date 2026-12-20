import { CATEGORIES } from "../receipts/reading.js";

export interface Entry {
  number: number;
  receiptId: number;
  receiptDate: string;
  approvedOn: string;
  label: string;
  expenseAccount: string;
  total: number;
  vat: number;
  employeeAccount: string;
  employeeCode: string;
  employeeName: string;
}
export interface Line {
  account: string;
  accountName: string;
  auxiliary: string;
  auxiliaryName: string;
  debit: number;
  credit: number;
}

const ACCOUNT_NAMES = new Map<string, string>(Object.values(CATEGORIES).map((c) => [c.account, c.accountName]));
export const VAT_ACCOUNT = "445660";

/** The two or three lines of an expense. They balance because all of them come from the total and the VAT. */
export function linesOf(e: Pick<Entry, "expenseAccount" | "total" | "vat" | "employeeAccount" | "employeeCode" | "employeeName">): Line[] {
  const line = (account: string, accountName: string, debit: number, credit = 0, auxiliary = "", auxiliaryName = ""): Line => ({
    account,
    accountName,
    auxiliary,
    auxiliaryName,
    debit,
    credit,
  });
  return [
    line(e.expenseAccount, ACCOUNT_NAMES.get(e.expenseAccount) ?? "Charges", e.total - e.vat),
    ...(e.vat ? [line(VAT_ACCOUNT, "TVA sur autres biens et services", e.vat)] : []),
    line(e.employeeAccount, "Notes de frais à rembourser", 0, e.total, e.employeeCode, e.employeeName),
  ];
}

/** The first 18 columns of article A47 A-1 of the Livre des procédures fiscales, in its order. */
const COLUMNS = [
  "JournalCode",
  "JournalLib",
  "EcritureNum",
  "EcritureDate",
  "CompteNum",
  "CompteLib",
  "CompAuxNum",
  "CompAuxLib",
  "PieceRef",
  "PieceDate",
  "EcritureLib",
  "Debit",
  "Credit",
  "EcritureLet",
  "DateLet",
  "ValidDate",
  "Montantdevise",
  "Idevise",
];
const amount = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");
const compact = (date: string) => date.replaceAll("-", "");
/** A tab or a line break in a name would shift the columns. A leading = + - @ could run as a formula in a spreadsheet. */
const text = (s: string) =>
  s
    .replace(/[\s|]+/g, " ")
    .trim()
    .replace(/^[=+\-@]+/, "");

/** Tab-separated file with the columns, dates and decimal commas of the FEC. It holds the expense journal only, not a whole year's FEC. */
export function ledgerFile(entries: Entry[]): string {
  const rows = entries.flatMap((e) =>
    linesOf(e).map((l) => [
      "NDF",
      "Notes de frais",
      `NDF${String(e.number).padStart(6, "0")}`,
      compact(e.receiptDate),
      l.account,
      l.accountName,
      text(l.auxiliary),
      text(l.auxiliaryName),
      `RECU-${e.receiptId}`,
      compact(e.receiptDate),
      text(e.label),
      amount(l.debit),
      amount(l.credit),
      "",
      "",
      compact(e.approvedOn),
      "",
      "",
    ]),
  );
  return [COLUMNS, ...rows].map((r) => `${r.join("\t")}\r\n`).join("");
}
