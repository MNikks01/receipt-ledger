import { createHash } from "node:crypto";
import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { todayInParis } from "../../lib/dates.js";
import { IdParams, line, PageQuery } from "../../lib/params.js";
import type { CompanyRepository } from "../company/repository.js";
import { linesOf } from "../ledger/entry.js";
import { fileType, MAX_FILE } from "./files.js";
import { CATEGORIES, CATEGORY_IDS, isComplete, problemsOf, VAT_RATES, type Reading } from "./reading.js";
import { previewOf, STATUSES, type Decision, type ReceiptRepository } from "./repository.js";

const Upload = z.object({
  employeeId: z.number().int().positive(),
  /** Base64 of a JPEG, PNG, WebP or PDF. */
  file: z.base64().max(Math.ceil(MAX_FILE / 3) * 4),
  note: z.union([line(500), z.literal("")]).default(""),
});
/** Cents, up to 100,000 euros. */
const Cents = z.number().int().min(0).max(10_000_000);
const Correction = z.object({
  kind: z.enum(["receipt", "card_slip"]),
  supplier: line(120),
  issuedOn: z.iso.date(),
  category: z.enum(CATEGORY_IDS),
  total: Cents,
  vat: z
    .array(z.object({ rate: z.number().refine((r) => VAT_RATES.includes(r), "is not a French VAT rate"), base: Cents, tax: Cents }))
    .max(6),
  customer: line(120).nullable(),
});
const ListQuery = PageQuery.extend({ status: z.enum(STATUSES).optional() });
const Approval = z.object({ allowDuplicate: z.boolean().default(false) });
const Rejection = z.object({ reason: line(300) });

const REFUSED: Record<Exclude<Decision, "ok">, { status: number; error: string }> = {
  missing: { status: 404, error: "Receipt not found" },
  not_open: { status: 409, error: "The receipt is not waiting for approval" },
  incomplete: { status: 409, error: "Complete the receipt first" },
  no_company: { status: 409, error: "Enter the company's name and SIREN first" },
  duplicate: { status: 409, error: "This looks like a receipt that is already here" },
};

export function receiptRoutes(deps: {
  repo: ReceiptRepository;
  companies: CompanyRepository;
  authenticate: RequestHandler;
  limit: RequestHandler;
}): Router {
  const { repo, companies, authenticate, limit } = deps;
  const router = Router();
  const json = express.json({ limit: "10kb" });
  const missing = { error: REFUSED.missing.error };

  /** The receipt with its entry: the booked one, or while it is open, what approving it would book and how much VAT that deducts and why. */
  const detail = async (apiKeyId: number, id: number) => {
    const [receipt, company] = await Promise.all([repo.get(apiKeyId, id), companies.get(apiKeyId)]);
    if (!receipt) return null;
    if (receipt.status !== "review") {
      const entry = receipt.entryNumber === null ? undefined : await repo.entry(apiKeyId, id);
      return { ...receipt, deduction: null, lines: entry ? linesOf(entry) : [] };
    }
    const deduction = previewOf(receipt, company?.name ?? null);
    const lines =
      deduction && isComplete(receipt)
        ? linesOf({
            expenseAccount: CATEGORIES[receipt.category].account,
            total: receipt.total,
            vat: deduction.vat,
            employeeAccount: company?.employeeAccount ?? "467000",
            employeeCode: "",
            employeeName: receipt.employee,
          })
        : [];
    return { ...receipt, deduction, lines };
  };

  router.get("/v1/categories", authenticate, (_req, res) => {
    res.json({ categories: Object.entries(CATEGORIES).map(([id, { label, account }]) => ({ id, label, account })) });
  });

  // The large parser runs only for callers with a key and within the limit.
  router.post("/v1/receipts", authenticate, limit, express.json({ limit: "7mb" }), async (req, res) => {
    const body = Upload.parse(req.body);
    const file = Buffer.from(body.file, "base64");
    const type = fileType(file);
    if (!type) return void res.status(400).json({ error: "The file is not a photo (JPEG, PNG, WebP) or a PDF" });
    const hash = createHash("sha256").update(file).digest("hex");
    const made = await repo.create(res.locals.apiKeyId!, { employeeId: body.employeeId, file, type, hash, note: body.note });
    if (!made) return void res.status(404).json({ error: "Employee not found" });
    res.status(made.created ? 202 : 200).json({ id: made.id, alreadyUploaded: !made.created });
  });

  router.get("/v1/receipts", authenticate, async (req, res) => {
    const { status, ...page } = ListQuery.parse(req.query);
    res.json(await repo.list(res.locals.apiKeyId!, page, status));
  });

  router.get("/v1/receipts/:id", authenticate, async (req, res) => {
    const receipt = await detail(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!receipt) return void res.status(404).json(missing);
    res.json(receipt);
  });

  router.get("/v1/receipts/:id/file", authenticate, async (req, res) => {
    const file = await repo.file(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!file) return void res.status(404).json({ error: "File not found" });
    res.set({ "content-type": file.type, "cache-control": "private, no-store" }).send(file.data);
  });

  router.put("/v1/receipts/:id", authenticate, json, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const reading: Reading = Correction.parse(req.body);
    const [problem] = problemsOf(reading, todayInParis());
    if (problem) return void res.status(400).json({ error: problem });
    const saved = await repo.correct(res.locals.apiKeyId!, id, reading);
    const receipt = await detail(res.locals.apiKeyId!, id);
    if (!receipt) return void res.status(404).json(missing);
    if (!saved) return void res.status(409).json({ error: REFUSED.not_open.error });
    res.json(receipt);
  });

  const answer = async (res: express.Response, id: number, decision: Decision) => {
    if (decision !== "ok") return void res.status(REFUSED[decision].status).json({ error: REFUSED[decision].error, code: decision });
    res.json(await detail(res.locals.apiKeyId!, id));
  };
  router.post("/v1/receipts/:id/approve", authenticate, json, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const { allowDuplicate } = Approval.parse(req.body ?? {});
    await answer(res, id, await repo.approve(res.locals.apiKeyId!, id, { today: todayInParis(), allowDuplicate }));
  });
  router.post("/v1/receipts/:id/reject", authenticate, json, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    await answer(res, id, await repo.reject(res.locals.apiKeyId!, id, Rejection.parse(req.body).reason));
  });
  return router;
}
