// Draws the sample receipts in demo/receipts. Run it again only to change them: node demo/make.ts
// Every shop, person and company on them is invented.
import { writeFileSync } from "node:fs";
import sharp from "sharp";

const STAMP = ["ATELIER DURAND SAS", "12 rue des Lilas, 69003 Lyon"];
type Row = string | [string, string];
const RECEIPTS: Record<string, { rows: Row[]; stamp?: boolean; fade?: boolean }> = {
  "meal.jpg": {
    rows: [
      "BRASSERIE DES HALLES",
      "4 place du Marché, 69002 Lyon",
      "",
      "Date : 12/12/2026   13:24",
      "Table 7   3 couverts",
      "",
      ["3 Menu du jour", "57,00"],
      ["3 Café", "6,60"],
      ["1 Carafe de vin", "18,00"],
      "",
      ["TOTAL TTC", "81,60 EUR"],
      "",
      "Taux       HT       TVA",
      "10,00%   57,82     5,78",
      "20,00%   15,00     3,00",
      "",
      "Merci de votre visite",
    ],
  },
  "fuel.jpg": {
    rows: [
      "STATION DU PONT",
      "Route de Grenoble, 69800 Saint-Priest",
      "",
      "Le 14/12/2026 à 08:12",
      "Pompe 3   GAZOLE B7",
      "Volume   41,86 L   1,720 EUR/L",
      "",
      ["TOTAL TTC", "72,00 EUR"],
      ["Montant HT", "60,00"],
      ["TVA 20,00%", "12,00"],
      "",
      "Client :",
      "ATELIER DURAND SAS",
      "12 rue des Lilas, 69003 Lyon",
    ],
  },
  "hotel.jpg": {
    rows: [
      "HOTEL DU PARC",
      "28 avenue Foch, 75016 Paris",
      "",
      "Facture 2026-1187",
      "Date : 10/12/2026",
      "Client : ATELIER DURAND SAS",
      "12 rue des Lilas, 69003 Lyon",
      "",
      ["1 nuitée chambre simple", "132,00"],
      "",
      ["TOTAL TTC", "132,00 EUR"],
      ["Montant HT", "120,00"],
      ["TVA 10,00%", "12,00"],
    ],
  },
  "supplies.jpg": {
    rows: [
      "PAPETERIE CENTRALE",
      "9 cours Gambetta, 69007 Lyon",
      "",
      "Facture F-20417 du 15/12/2026",
      "Client : ATELIER DURAND SAS",
      "12 rue des Lilas, 69003 Lyon",
      "",
      ["4 Ramette A4", "19,60"],
      ["1 Cartouche encre", "29,00"],
      "",
      ["TOTAL TTC", "48,60 EUR"],
      ["Total HT", "40,50"],
      ["TVA 20%", "8,10"],
    ],
  },
  "taxi.jpg": {
    rows: [
      "TAXI BERNARD",
      "Reçu de course",
      "",
      "Date : 10/12/2026   18:45",
      "Gare de Lyon - avenue Foch",
      "",
      ["TOTAL TTC", "33,00 EUR"],
      ["dont TVA 10,00%", "3,00"],
    ],
  },
  "card-slip.jpg": {
    rows: [
      "CARTE BANCAIRE",
      "CHEZ MARIUS RESTAURANT",
      "69001 LYON",
      "",
      "AID A0000000421010",
      "Le 16/12/2026 à 13:51",
      "AUTORISATION 418222",
      "",
      ["MONTANT", "46,00 EUR"],
      "",
      "DEBIT",
      "TICKET CLIENT A CONSERVER",
    ],
  },
  "faded.jpg": {
    fade: true,
    rows: [
      "PARKING BELLECOUR",
      "Place Bellecour, 69002 Lyon",
      "",
      "Sortie 17/12/2026   19:02",
      "Durée 03:10",
      "",
      ["TOTAL TTC", "12,00 EUR"],
      "dont TVA 20%",
    ],
  },
};
RECEIPTS["meal-stamped.jpg"] = { rows: RECEIPTS["meal.jpg"]!.rows, stamp: true };

const esc = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
for (const [name, { rows, stamp, fade }] of Object.entries(RECEIPTS)) {
  const [w, step] = [640, 34];
  const h = rows.length * step + (stamp ? 210 : 90);
  const ink = fade ? "#8d8d88" : "#222";
  const lines = rows.map((row, i) => {
    const y = 70 + i * step;
    const big = i === 0 || (Array.isArray(row) && /^(TOTAL TTC|MONTANT)/.test(row[0]));
    const style = `font-family="Courier New, Courier, monospace" font-size="${big ? 27 : 22}" font-weight="${big ? 700 : 500}" fill="${ink}" xml:space="preserve"`;
    return typeof row === "string"
      ? `<text x="40" y="${y}" ${style}>${esc(row)}</text>`
      : `<text x="40" y="${y}" ${style}>${esc(row[0])}</text><text x="${w - 40}" y="${y}" text-anchor="end" ${style}>${esc(row[1])}</text>`;
  });
  const y = h - 130;
  const mark = stamp
    ? `<g fill="none" stroke="#27408b" stroke-width="3"><rect x="110" y="${y}" width="420" height="90" rx="6"/></g>` +
      STAMP.map(
        (t, i) =>
          `<text x="320" y="${y + 38 + i * 32}" text-anchor="middle" font-family="Helvetica, Arial" font-size="${i ? 21 : 27}" font-weight="700" fill="#27408b">${esc(t)}</text>`,
      ).join("")
    : "";
  const paper = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="#fbfaf5"/>${lines.join("")}${mark}</svg>`;
  // On a table and slightly askew, like a photo.
  const tilted = await sharp(Buffer.from(paper)).rotate(0.8, { background: "#b9a58a" }).toBuffer();
  const photo = await sharp(tilted)
    .extend({ top: 50, bottom: 50, left: 50, right: 50, background: "#b9a58a" })
    .jpeg({ quality: 80 })
    .toBuffer();
  writeFileSync(new URL(`receipts/${name}`, import.meta.url), photo);
}
