import { describe, expect, it } from "vitest";
import { day, euros, plural, toCents } from "@/lib/format";

describe("format", () => {
  it("shows the day itself, whatever the server's clock", () => expect(day("2026-12-01")).toBe("1 Dec 2026"));
  it("writes euros", () => expect([euros(123_450), euros(0)]).toEqual(["€1,234.50", "€0.00"]));
  it("reads amounts typed the French or the English way, and refuses what is not one", () => {
    expect([toCents("1 234,50"), toCents("81.6"), toCents("0"), toCents("12,00 €")]).toEqual([123_450, 8160, 0, 1200]);
    for (const bad of ["", "-1", "1.234", "1,234.50", "12a", "1e5"]) expect(toCents(bad)).toBeNull();
  });
  it("counts in words", () => expect([plural(1, "entry", "entries"), plural(2, "entry", "entries")]).toEqual(["1 entry", "2 entries"]));
});
