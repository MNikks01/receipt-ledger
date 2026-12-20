import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { fileType } from "../../src/modules/receipts/files.js";
import { ocrText } from "../../src/modules/receipts/ocr.js";
import { parseReceipt } from "../../src/modules/receipts/parse.js";
import { pdfText } from "../../src/modules/receipts/pdf.js";

const read = (text: string, note = "") => parseReceipt(text, { note, company: "Atelier Durand" });
const photo = (name: string) => readFile(new URL(`../../demo/receipts/${name}`, import.meta.url));

describe("OCR on the sample photos", () => {
  it.each([
    ["meal.jpg", { supplier: "BRASSERIE DES HALLES", issuedOn: "2026-12-12", category: "meal", total: 8160, customer: null }, [578, 300]],
    ["meal-stamped.jpg", { category: "meal", total: 8160, customer: "Atelier Durand" }, [578, 300]],
    ["fuel.jpg", { supplier: "STATION DU PONT", category: "fuel", total: 7200, customer: "Atelier Durand" }, [1200]],
    ["hotel.jpg", { issuedOn: "2026-12-10", category: "hotel", total: 13_200 }, [1200]],
    ["supplies.jpg", { issuedOn: "2026-12-15", category: "supplies", total: 4860 }, [810]],
    ["taxi.jpg", { category: "transport", total: 3300 }, [300]],
    ["card-slip.jpg", { kind: "card_slip", supplier: "CHEZ MARIUS RESTAURANT", total: 4600 }, []],
  ])("reads %s", async (name, expected, taxes) => {
    const { reading, problems } = read(await ocrText(await photo(name)));
    expect(reading).toMatchObject(expected);
    expect(reading.vat.map((l) => l.tax)).toEqual(taxes);
    expect(problems).toEqual([]);
  });
  it("says so when VAT is mentioned without an amount", async () =>
    expect(read(await ocrText(await photo("faded.jpg"))).problems).toEqual(["VAT is mentioned but its amount could not be read"]));
  it("refuses what is not an image, and stops at the time limit", async () => {
    await expect(ocrText(Buffer.from("not an image"))).rejects.toThrow("The photo could not be read");
    await expect(ocrText(await photo("meal.jpg"), 1)).rejects.toThrow("The photo took too long to read");
  });
});

it("survives a time limit at any moment of the start, and reads the next photo", async () => {
  // Vitest fails the run on an unhandled rejection, which is what would stop the worker.
  const image = await photo("fuel.jpg");
  for (let ms = 1; ms <= 100; ms += 10) await ocrText(image, ms).catch(() => {});
  expect(read(await ocrText(image)).reading.total).toBe(7200);
});

describe("parser", () => {
  it.each([
    ["Le 3 décembre 2026", "2026-12-03"],
    ["1er août 2026", "2026-08-01"],
    ["05.11.26 12:00", "2026-11-05"],
    ["31/02/2026", null],
    ["no date", null],
  ])("reads the date %s", (line, date) => expect(read(`Shop\n${line}`).reading.issuedOn).toBe(date));
  it("takes the total with tax, not the total before tax, the change or a subtotal", () => {
    expect(read("Shop\nSous-total 99,00\nTotal HT 50,00\nTotal 60,00\nRendu 140,00").reading.total).toBe(6000);
    expect(read("Shop\nNet à payer 1 234,50 €").reading.total).toBe(123_450);
    expect(read("Shop\nTotal HT 50,00").reading.total).toBeNull();
  });
  it("leaves out a VAT line whose amounts do not confirm each other", () =>
    expect(read("Shop\nTOTAL TTC 60,00\nTVA 20% 50,00 11,00").reading.vat).toEqual([]));
  it("reads the tax alone if it fits the total", () =>
    expect(read("Shop\nTOTAL TTC 42,20\ndont TVA 5,5% 2,20").reading.vat).toEqual([{ rate: 550, base: 4000, tax: 220 }]));
  it("makes a meal with guests out of the note", () => {
    expect(read("Restaurant X\nTOTAL 10,00", "Déjeuner avec Mme Petit").reading.category).toBe("client_meal");
    expect(read("Restaurant X\nTOTAL 10,00", "seul").reading.category).toBe("meal");
  });
  it("does not mind a VAT number", () => expect(read("Shop\nTVA intra FR40303265045\nTOTAL 10,00").problems).toEqual([]));
  it("does not take the seller for the customer", () => expect(read("Atelier Durand\nTOTAL 10,00").reading.customer).toBeNull());
  it("survives a huge page", () => expect(read("1 ".repeat(200_000)).reading.total).toBeNull());
});

it("knows files by their first bytes", async () => {
  expect(fileType(await photo("meal.jpg"))).toBe("image/jpeg");
  expect(fileType(Buffer.from("%PDF-1.7"))).toBe("application/pdf");
  expect(fileType(Buffer.from("<svg onload=alert(1)>"))).toBeNull();
  expect(fileType(Buffer.alloc(0))).toBeNull();
});
it("reports a damaged PDF", () => expect(pdfText(Buffer.from("%PDF-1.7 nothing"))).rejects.toThrow("The PDF is damaged or too large"));
