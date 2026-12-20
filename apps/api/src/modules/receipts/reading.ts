/** What a receipt says. Money is in cents, VAT rates in hundredths of a percent (2000 = 20%). */
export interface VatLine {
  rate: number;
  base: number;
  tax: number;
}
export interface Reading {
  /** A card slip proves that money was paid, not what for. */
  kind: "receipt" | "card_slip";
  supplier: string | null;
  issuedOn: string | null;
  category: Category | null;
  total: number | null;
  vat: VatLine[];
  /** The customer named on the receipt, as printed or written on it. */
  customer: string | null;
}
export interface CompleteReading extends Reading {
  supplier: string;
  issuedOn: string;
  category: Category;
  total: number;
}

/**
 * Accounts of the plan comptable général, and how much of the VAT can be deducted:
 * none: hotel nights of staff (CGI ann. II art. 206 IV 2 2°) and the transport of people (5°);
 * fuel: 80% for passenger vehicles, all for utility vehicles (CGI art. 298 4 1°);
 * self: deductible, and the customer may write the company's name on the receipt (BOI-TVA-DECLA-30-20-20-20 §80-150).
 */
export const CATEGORIES = {
  meal: { label: "Meal on a trip", account: "625600", accountName: "Missions", vat: "self" },
  client_meal: { label: "Meal with guests", account: "625700", accountName: "Réceptions", vat: "self" },
  hotel: { label: "Hotel", account: "625600", accountName: "Missions", vat: "none" },
  transport: { label: "Train, plane, taxi", account: "625100", accountName: "Voyages et déplacements", vat: "none" },
  fuel: { label: "Fuel", account: "606100", accountName: "Fournitures non stockables", vat: "fuel" },
  toll: { label: "Motorway toll", account: "625100", accountName: "Voyages et déplacements", vat: "self" },
  parking: { label: "Parking", account: "625100", accountName: "Voyages et déplacements", vat: "self" },
  supplies: { label: "Office supplies", account: "606400", accountName: "Fournitures administratives", vat: "full" },
  post: { label: "Post and telecom", account: "626000", accountName: "Frais postaux et de télécommunications", vat: "full" },
} as const;
export type Category = keyof typeof CATEGORIES;
export const CATEGORY_IDS = Object.keys(CATEGORIES) as [Category, ...Category[]];

/** The VAT rates of mainland France, and 0 for what carries none, such as a tip. */
export const VAT_RATES = [2000, 1000, 550, 210, 0];
export const taxOf = (line: Pick<VatLine, "base" | "rate">) => Math.round((line.base * line.rate) / 10_000);
export const vatTotal = (vat: VatLine[]) => vat.reduce((sum, l) => sum + l.tax, 0);

export const euros = (cents: number) => `${(cents / 100).toFixed(2)} €`;

/** Why a reading cannot become an entry yet. Empty means that it is complete and that its amounts agree. */
export function problemsOf(r: Reading, today: string): string[] {
  const problems: string[] = [];
  if (!r.supplier) problems.push("The supplier is missing");
  if (!r.issuedOn) problems.push("The date is missing");
  else if (r.issuedOn > today) problems.push("The date is in the future");
  if (!r.category) problems.push("The kind of expense is missing");
  if (!r.total) problems.push("The total is missing");
  for (const l of r.vat) {
    if (!VAT_RATES.includes(l.rate)) problems.push(`${l.rate / 100}% is not a French VAT rate`);
    // Tills round each item, so a few cents of difference are normal.
    else if (Math.abs(taxOf(l) - l.tax) > 2) problems.push(`The VAT at ${l.rate / 100}% does not match its base`);
  }
  const sum = r.vat.reduce((s, l) => s + l.base + l.tax, 0);
  if (r.total && r.vat.length && Math.abs(sum - r.total) > 2)
    problems.push(`The VAT lines add up to ${euros(sum)}, the total is ${euros(r.total)}`);
  return problems;
}

/** Complete, for TypeScript too. Call problemsOf first: it names what is missing. */
export const isComplete = (r: Reading): r is CompleteReading => Boolean(r.supplier && r.issuedOn && r.category && r.total);
