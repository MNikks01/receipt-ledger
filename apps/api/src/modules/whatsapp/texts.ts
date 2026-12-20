import { frenchDate } from "../../lib/dates.js";
import type { Deduction, Reason } from "../ledger/vat.js";
import type { Reading } from "../receipts/reading.js";

/** What employees read on WhatsApp, in French. */
export const HELP = "Envoyez une photo de votre reçu. Vous pouvez y ajouter un mot, par exemple le nom de vos invités.";
export const NOTED = "C'est noté.";

const euros = (cents: number) => `${(cents / 100).toFixed(2).replace(".", ",")} €`;
const what = (r: Pick<Reading, "supplier" | "total" | "issuedOn">) =>
  [r.supplier, r.total === null ? null : euros(r.total), r.issuedOn && frenchDate(r.issuedOn)].filter(Boolean).join(", ");

const WHY: Record<Reason, (d: Deduction, company: string) => string> = {
  all: () => "",
  fuel: () => "",
  no_vat: () => "",
  excluded: () => "",
  card_slip: () => " C'est un ticket de carte bancaire : envoyez aussi le reçu détaillé, en réponse à ce message.",
  write_name: (d, company) =>
    ` Le nom de la société n'y figure pas et ${euros(d.recoverable)} de TVA seraient perdus. Écrivez « ${company} » et son adresse sur le reçu, puis renvoyez la photo en réponse à ce message.`,
  needs_invoice: (d, company) =>
    ` Le nom de la société n'y figure pas et ${euros(d.recoverable)} de TVA seraient perdus. Demandez au commerçant une facture au nom de « ${company} » et envoyez-la en réponse à ce message.`,
};

/** deduction is null while something is missing: the accountant completes the receipt, the employee has nothing to do. */
export function receivedText(r: Reading, deduction: Deduction | null, company: string): string {
  if (!deduction) return `Bien reçu${what(r) ? ` : ${what(r)}` : ""}. Votre comptable complétera ce qui n'est pas lisible.`;
  return `Bien reçu : ${what(r)}.${WHY[deduction.reason](deduction, company)}`;
}
export const unreadableText = "Le fichier n'a pas pu être ouvert. Envoyez une photo (JPEG ou PNG) ou un PDF, de 5 Mo au plus.";
export const rejectedText = (r: Pick<Reading, "supplier" | "total" | "issuedOn">, reason: string) =>
  `Votre reçu${what(r) ? ` (${what(r)})` : ""} a été refusé : ${reason}`;
