/** A real calendar date as YYYY-MM-DD, or null: 31 February would roll over into March. */
export function isoDate(year: number, month: number, day: number): string | null {
  const y = year < 100 ? 2000 + year : year;
  const d = new Date(Date.UTC(y, month - 1, day));
  if (y < 2000 || y > 2100 || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}
/** Today in France as YYYY-MM-DD. */
export const todayInParis = (now = new Date()): string => now.toLocaleDateString("en-CA", { timeZone: "Europe/Paris" });
/** "2026-12-15" as "15/12/2026". */
export const frenchDate = (date: string): string => date.split("-").reverse().join("/");
