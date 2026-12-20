/** "2026-12-01" becomes "1 Dec 2026". Dates have no time, so they are read in UTC. */
export const day = (date: string) =>
  new Date(date).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** Cents as euros: €1,234.50. */
export const euros = (cents: number) => new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(cents / 100);

/** "1 234,50" or "1234.5" typed by a person becomes 123450. Null if it is not an amount. */
export const toCents = (typed: string) => {
  const s = typed.replace(/[\s€]/g, "").replace(",", ".");
  return /^\d{1,6}(\.\d{1,2})?$/.test(s) ? Math.round(Number(s) * 100) : null;
};

/** 1 entry, 2 entries. */
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
