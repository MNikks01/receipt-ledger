import { describe, expect, it } from "vitest";
import { isSiren } from "../../src/modules/company/routes.js";
import { ledgerFile, linesOf, type Entry } from "../../src/modules/ledger/entry.js";
import { deduct, names } from "../../src/modules/ledger/vat.js";
import { problemsOf, type CompleteReading } from "../../src/modules/receipts/reading.js";

const meal: CompleteReading = {
  kind: "receipt",
  supplier: "Le Zinc",
  issuedOn: "2026-12-12",
  category: "meal",
  total: 11_000,
  vat: [{ rate: 1000, base: 10_000, tax: 1000 }],
  customer: "Atelier Durand",
};
const of = (change: Partial<CompleteReading>, vehicle: "passenger" | "utility" = "passenger") =>
  deduct({ ...meal, ...change }, "Atelier Durand", vehicle);

describe("VAT to deduct", () => {
  it("takes all of it on a meal in the company's name", () => expect(of({})).toEqual({ vat: 1000, reason: "all", recoverable: 0 }));
  it.each(["hotel", "transport"] as const)("takes none on %s, named or not", (category) =>
    expect(of({ category })).toEqual({ vat: 0, reason: "excluded", recoverable: 0 }),
  );
  it("takes 80% on fuel for a passenger car and all of it for a utility vehicle", () => {
    const fuel = { category: "fuel", total: 7201, vat: [{ rate: 2000, base: 6001, tax: 1200 }] } as const;
    expect(of({ ...fuel, vat: [...fuel.vat] })).toEqual({ vat: 960, reason: "fuel", recoverable: 0 });
    expect(of({ ...fuel, vat: [...fuel.vat] }, "utility").vat).toBe(1200);
    expect(of({ ...fuel, vat: [...fuel.vat], customer: null })).toEqual({ vat: 0, reason: "needs_invoice", recoverable: 960 });
  });
  it("lets the customer write the name on a restaurant bill up to 150 euros before tax, not above", () => {
    expect(of({ customer: null })).toEqual({ vat: 0, reason: "write_name", recoverable: 1000 });
    expect(of({ customer: null, total: 16_500, vat: [{ rate: 1000, base: 15_000, tax: 1500 }] }).reason).toBe("write_name");
    expect(of({ customer: null, total: 16_501, vat: [{ rate: 1000, base: 15_001, tax: 1500 }] }).reason).toBe("needs_invoice");
    expect(of({ customer: null, category: "supplies" }).reason).toBe("needs_invoice");
  });
  it.each(["toll", "parking"] as const)("lets the customer write the name on a %s receipt of any amount", (category) =>
    expect(of({ category, customer: null, total: 22_000, vat: [{ rate: 1000, base: 20_000, tax: 2000 }] })).toEqual({
      vat: 0,
      reason: "write_name",
      recoverable: 2000,
    }),
  );
  it("takes nothing from a card slip or without VAT", () => {
    expect(of({ kind: "card_slip", vat: [] }).reason).toBe("card_slip");
    expect(of({ vat: [] }).reason).toBe("no_vat");
  });
  it("knows the company by name, whatever the accents and the legal form, but not a part of another word", () => {
    expect(names("ATELIER DURAND S.A.S", "Atelier Durand")).toBe(true);
    expect(names("Société Éléa SARL", "elea")).toBe(true);
    expect(names("Durandal", "Durand")).toBe(false);
    expect(names(null, "Durand")).toBe(false);
    expect(names("anything", "SAS")).toBe(false);
  });
});

describe("problems of a reading", () => {
  const check = (change: object) => problemsOf({ ...meal, ...change }, "2026-12-20");
  it("accepts amounts that agree within the rounding of a till", () => {
    expect(check({})).toEqual([]);
    expect(check({ total: 11_002 })).toEqual([]);
    expect(check({ vat: [] })).toEqual([]);
  });
  it.each([
    [{ supplier: null, issuedOn: null, category: null, total: null, vat: [] }, "The supplier is missing"],
    [{ issuedOn: "2026-12-21" }, "The date is in the future"],
    [{ total: 11_003 }, "The VAT lines add up to 110.00 €, the total is 110.03 €"],
    [{ vat: [{ rate: 1000, base: 10_000, tax: 1003 }] }, "The VAT at 10% does not match its base"],
    [{ vat: [{ rate: 1960, base: 10_000, tax: 1960 }] }, "19.6% is not a French VAT rate"],
  ])("names what is wrong in %j", (change, problem) => expect(check(change)).toContain(problem));
});

describe("ledger file", () => {
  const entry: Entry = {
    number: 7,
    receiptId: 12,
    receiptDate: "2026-12-12",
    approvedOn: "2026-12-20",
    label: "=Le\tZinc\n- Meal",
    expenseAccount: "625600",
    total: 11_000,
    vat: 1000,
    employeeAccount: "467000",
    employeeCode: "MARTIN",
    employeeName: "Léa Martin",
  };
  it("writes the 18 columns of the FEC with tabs, decimal commas and compact dates", () => {
    const rows = ledgerFile([entry])
      .split("\r\n")
      .map((r) => r.split("\t"));
    expect(rows.slice(0, 4).every((r) => r.length === 18)).toBe(true);
    expect(rows[0]!.slice(0, 6)).toEqual(["JournalCode", "JournalLib", "EcritureNum", "EcritureDate", "CompteNum", "CompteLib"]);
    expect(rows[1]).toEqual(
      ["NDF", "Notes de frais", "NDF000007", "20261212", "625600", "Missions", "", "", "RECU-12", "20261212"].concat([
        "Le Zinc - Meal",
        "100,00",
        "0,00",
        "",
        "",
        "20261220",
        "",
        "",
      ]),
    );
    expect(rows[2]!.slice(4, 6)).toEqual(["445660", "TVA sur autres biens et services"]);
    expect(rows[3]!.slice(4, 8)).toEqual(["467000", "Notes de frais à rembourser", "MARTIN", "Léa Martin"]);
    expect(rows[4]).toEqual([""]);
  });
  it("balances, and leaves the VAT line out when there is none", () => {
    for (const vat of [0, 1, 1000]) {
      const lines = linesOf({ ...entry, vat });
      expect(lines).toHaveLength(vat ? 3 : 2);
      expect(lines.reduce((s, l) => s + l.debit - l.credit, 0)).toBe(0);
    }
  });
});

it("checks the last digit of a SIREN", () => {
  expect(["900000001", "732829320"].map(isSiren)).toEqual([true, true]);
  expect(["900000002", "90000000", "90000000a"].map(isSiren)).toEqual([false, false, false]);
});
