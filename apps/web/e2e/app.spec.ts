import { execFileSync } from "node:child_process";
import path from "node:path";
import { expect, test } from "@playwright/test";

const samples = path.resolve("../api/demo/receipts");
/** One WhatsApp message through the demo's stand-in for Meta. Returns the answer that the employee gets, and its id. */
function whatsapp(photo: string, caption: string, replyTo?: string) {
  const args = [path.resolve("../api/demo/whatsapp.ts"), path.join(samples, photo), caption, ...(replyTo ? ["--reply", replyTo] : [])];
  const out = execFileSync("node", args, { encoding: "utf8" });
  return { text: out, id: /\(message (\S+)\)/.exec(out)![1]! };
}

test.describe.configure({ mode: "serial" });

test("settings refuse a wrong SIREN and keep what was typed", async ({ page }) => {
  await page.goto("/settings");
  await page.getByLabel("Name, as receipts").fill("Atelier Durand");
  await page.getByLabel("SIREN").fill("900 000 002");
  await page.getByLabel("WhatsApp phone number ID").fill("100200300");
  await page.getByRole("button", { name: "Save company" }).click();
  await expect(page.getByText("is not a valid SIREN")).toBeVisible();
  await expect(page.getByLabel("SIREN")).toHaveValue("900 000 002");
  await page.getByLabel("SIREN").fill("900 000 001");
  await page.getByRole("button", { name: "Save company" }).click();
  await expect(page.getByText("Saved")).toBeVisible();

  await page.getByLabel("Full name").fill("Léa Martin");
  await page.getByLabel("WhatsApp number").fill("+33 6 12 34 56 78");
  await page.getByLabel("Auxiliary account code").fill("martin");
  await page.getByRole("button", { name: "Save employee" }).click();
  await expect(page.getByRole("cell", { name: "Léa Martin", exact: true })).toBeVisible();
});

test("from a photo on WhatsApp to the ledger file", async ({ page }) => {
  test.setTimeout(120_000);
  const first = whatsapp("meal.jpg", "Déjeuner avec Mme Petit, cliente");
  expect(first.text).toContain("8,78 € de TVA seraient perdus");
  await page.goto("/");
  await page.getByRole("link", { name: "BRASSERIE DES HALLES" }).first().click();
  await expect(page.getByText("€8.78 can still be saved")).toBeVisible();
  await expect(page.getByAltText("The receipt")).toHaveJSProperty("complete", true);

  whatsapp("meal-stamped.jpg", "", first.id);
  await page.goto("/");
  await expect(page.getByText("Replaced").first()).toBeVisible();
  await page.getByRole("link", { name: "BRASSERIE DES HALLES" }).first().click();
  await expect(page.getByText("All of the VAT is deductible")).toBeVisible();
  await expect(page.getByRole("cell", { name: "445660" })).toBeVisible();
  // A second run on the same stack finds the first one's receipt.
  const copy = page.getByLabel("This is a separate purchase, not a copy");
  if (await copy.count()) await copy.check();
  await page.getByRole("button", { name: "Approve and book" }).click();
  await expect(page.getByRole("heading", { name: "Receipts" })).toBeVisible();
  await expect(page.getByText("Booked", { exact: true }).nth(1)).toBeVisible();

  await page.getByRole("link", { name: "Exports" }).click();
  await expect(page.getByText("of VAT to deduct")).toBeVisible();
  await page.getByRole("button", { name: "Export new entries" }).click();
  await expect(page.getByText("Every approved receipt has been exported")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download" }).first().click();
  expect((await download).suggestedFilename()).toMatch(/^900000001-notes-de-frais-\d+\.txt$/);
});

test("a person completes what could not be read, and rejects what does not belong", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Add a receipt by hand").click();
  await page.getByLabel("Photo or PDF").setInputFiles(path.join(samples, "faded.jpg"));
  await page.getByRole("button", { name: "Add receipt" }).click();
  // "Already uploaded" if a run that stopped halfway left it open.
  await expect(page.getByText(/Receipt added|Already uploaded/)).toBeVisible();
  // A second run on the same stack finds the first one's receipt, already rejected.
  const open = page.getByRole("row").filter({ hasText: "PARKING BELLECOUR" }).filter({ hasText: "To approve" });
  await open.getByRole("link").first().click({ timeout: 30_000 });
  await expect(page.getByText("VAT is mentioned but its amount could not be read")).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve and book" })).toHaveCount(0);
  await page.getByLabel("Before VAT 1").fill("10,00");
  await page.getByLabel("VAT 1", { exact: true }).fill("3,00");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("The VAT at 20% does not match its base")).toBeVisible();
  await expect(page.getByLabel("Before VAT 1")).toHaveValue("10,00");
  await page.getByLabel("VAT 1", { exact: true }).fill("2,00");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("The customer may write the name and address on it")).toBeVisible();

  await page.getByText("Reject this receipt").click();
  await page.getByLabel(/^Reason/).fill("Dépense personnelle");
  await page.getByRole("button", { name: "Reject", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Receipts" })).toBeVisible();
  await expect(page.getByText("Rejected", { exact: true }).nth(1)).toBeVisible();
});

test("a file that is no photo is refused", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Add a receipt by hand").click();
  await page.getByLabel("Photo or PDF").setInputFiles({ name: "x.jpg", mimeType: "image/jpeg", buffer: Buffer.from("<svg/>") });
  await page.getByRole("button", { name: "Add receipt" }).click();
  await expect(page.getByText("The file is not a photo")).toBeVisible();
});

test("every page sends its security headers", async ({ request }) => {
  const headers = (await request.get("/")).headers();
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["content-security-policy"]).toContain("frame-ancestors");
});
