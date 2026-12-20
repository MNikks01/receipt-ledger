import { isoDate } from "../../lib/dates.js";
import { names } from "../ledger/vat.js";
import { taxOf, type Category, type Reading, type VatLine } from "./reading.js";

const MONTHS = ["jan", "fev", "mar", "avr", "mai", "juin", "juil", "aou", "sep", "oct", "nov", "dec"];
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Amounts with two decimals: "42,50", "1 234.50". A space only counts between groups of three digits. */
const AMOUNT = /(?<![\d.,])(\d{1,3}(?: \d{3})+|\d{1,6}) ?[.,] ?(\d{2})(?![\d%]| ?%|[.,/]\d)/g;
const amountsIn = (line: string) => [...line.matchAll(AMOUNT)].map((m) => Number(m[1]!.replaceAll(" ", "")) * 100 + Number(m[2]));

function findDate(lines: string[]): string | null {
  for (const l of lines) {
    const n = /(?<!\d)(\d{1,2})\s?[/.-]\s?(\d{1,2})\s?[/.-]\s?(\d{4}|\d{2})(?!\d)/.exec(l);
    const found = n && isoDate(Number(n[3]), Number(n[2]), Number(n[1]));
    if (found) return found;
    const w = /(?<!\d)(\d{1,2})(?:er)? ([a-z]{3,9})\.? (\d{4})(?!\d)/.exec(l);
    const month = w ? MONTHS.findIndex((m) => w[2]!.startsWith(m)) + 1 : 0;
    const written = month ? isoDate(Number(w![3]), month, Number(w![1])) : null;
    if (written) return written;
  }
  return null;
}

function findTotal(lines: string[]): number | null {
  const candidates = lines
    .map((l) => ({ l, amount: amountsIn(l).at(-1) }))
    .filter((c): c is { l: string; amount: number } => c.amount !== undefined && !/\bh\.?t\b|\btva\b|sous[ -]?total|rendu|%/.test(c.l));
  for (const label of [/\bttc\b/, /net a payer|a payer/, /\btotal\b/, /\bmontant\b/]) {
    const found = candidates.filter((c) => label.test(c.l));
    if (found.length) return Math.max(...found.map((c) => c.amount)) || null;
  }
  return null;
}

// OCR often reads % as $; the amounts still have to confirm the rate.
const RATE = /(?<![\d.,])(20|10|5[.,]50?|2[.,]10?)(?:[.,]0{1,2})? ?[%$]/;
/** A VAT line is only kept if its amounts confirm each other, so a misread digit leaves a gap for a person and not a wrong sum. */
function findVat(lines: string[], total: number | null): VatLine[] {
  const found: VatLine[] = [];
  for (const l of lines) {
    const m = RATE.exec(l);
    if (!m) continue;
    const rate = Math.round(Number(m[1]!.replace(",", ".")) * 100);
    const amounts = amountsIn(l.replace(RATE, " "));
    const pair = amounts
      .flatMap((base) => amounts.map((tax) => ({ rate, base, tax })))
      .find((p) => p.tax > 0 && p.base > p.tax && Math.abs(taxOf(p) - p.tax) <= 1);
    // Only the tax is printed: it can be checked if this is the only rate on the receipt.
    const alone = amounts
      .map((tax) => ({ rate, base: (total ?? 0) - tax, tax }))
      .find((p) => p.tax > 0 && p.base > 0 && Math.abs(taxOf(p) - p.tax) <= 1);
    const line = pair ?? alone;
    if (line && !found.some((f) => f.rate === rate)) found.push(line);
  }
  return found;
}

const KINDS: [Category, RegExp][] = [
  ["hotel", /\bhotel\b|nuitee|chambre/],
  ["toll", /\bpeage\b|autoroute/],
  ["parking", /parking|stationnement|parcmetre/],
  ["fuel", /gazole|sans plomb|\bsp ?9[58]\b|\be10\b|\be85\b|carburant|\bdiesel\b/],
  ["transport", /\bsncf\b|\btaxi\b|\buber\b|\bratp\b|\btgv\b|billet|embarquement|\bvtc\b/],
  ["meal", /restaurant|brasserie|bistro|couvert|\bcafe\b|\btable\b|dejeuner|diner|boulangerie|pizzeria/],
  ["post", /la poste|affranchissement|colissimo|timbre/],
  ["supplies", /papeterie|fourniture|bureautique|ramette|cartouche/],
];
/** "Déjeuner avec Mme Petit (client)" makes a meal a meal with guests. */
const GUESTS = /\bclients?\b|prospect|invite|fournisseur|partenaire|\bavec\b/;

/** Reads the text of a French receipt by rules. What it cannot confirm stays open for a person. */
export function parseReceipt(raw: string, context: { note: string; company: string }): { reading: Reading; problems: string[] } {
  const printed = raw
    .split("\n")
    .map((l) => l.trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 200);
  const lines = printed.map(plain);
  const all = lines.join("\n");
  const total = findTotal(lines);
  const vat = findVat(lines, total);
  const kind = /carte bancaire|\bcb\b.*contact|ticket client/.test(all) && !vat.length && /debit|autorisation|\baid\b/.test(all);
  const category = KINDS.find(([, words]) => words.test(all))?.[0] ?? null;
  const supplier = printed.find(
    (l) => /\p{L}{3}/u.test(l) && !/^(ticket|facture|recu|re[çc]u|duplicata|bienvenue|carte bancaire)\b/i.test(l),
  );
  const reading: Reading = {
    kind: kind ? "card_slip" : "receipt",
    supplier: supplier?.slice(0, 120) ?? null,
    issuedOn: findDate(lines),
    category: category === "meal" && GUESTS.test(plain(context.note)) ? "client_meal" : category,
    total,
    vat,
    customer: printed.slice(1).some((l) => names(l, context.company)) ? context.company : null,
  };
  // "TVA non applicable" and a VAT number are not amounts.
  const unread =
    !vat.length && !kind && lines.some((l) => /\btva\b/.test(l) && !/non applicable|exonere|\bfr ?\d|n[°o] ?(de )?tva|tva intra/.test(l));
  return { reading, problems: unread ? ["VAT is mentioned but its amount could not be read"] : [] };
}
