import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, line, PageQuery } from "../../lib/params.js";
import { names } from "../ledger/vat.js";
import { Taken, type CompanyRepository } from "./repository.js";

/** A SIREN ends in a Luhn check digit, so a mistyped one is refused. */
export function isSiren(s: string): boolean {
  if (!/^\d{9}$/.test(s)) return false;
  const sum = [...s].reduce((total, c, i) => {
    const n = Number(c) * (i % 2 ? 2 : 1);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0;
}
/** "+33 6 12 34 56 78" as WhatsApp writes it: 33612345678. */
const Phone = z
  .string()
  .max(30)
  .transform((s) => s.replace(/[\s().+-]/g, ""))
  .pipe(z.string().regex(/^[1-9]\d{7,14}$/, "must be an international number, such as +33 6 12 34 56 78"));

const CompanyBody = z.object({
  name: line(120).refine((s) => names(s, s), "needs letters or digits"),
  siren: z
    .string()
    .max(20)
    .transform((s) => s.replace(/\s/g, ""))
    .refine(isSiren, "is not a valid SIREN: check each digit"),
  waPhoneNumberId: z
    .string()
    .regex(/^\d{5,30}$/, "must be the phone number ID from Meta, digits only")
    .nullable(),
  employeeAccount: z.string().regex(/^4\d{5}$/, "must be a class 4 account of 6 digits, such as 467000"),
});
const EmployeeBody = z.object({
  name: line(120),
  phone: Phone,
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,17}$/, "must be 2 to 17 letters or digits"),
  vehicle: z.enum(["passenger", "utility"]).default("passenger"),
});

export function companyRoutes({ repo, authenticate }: { repo: CompanyRepository; authenticate: RequestHandler }): Router {
  const router = Router();
  const json = express.json({ limit: "10kb" });
  /** Answers 409 for a value that is taken, and passes other errors on. */
  const orConflict = async (res: express.Response, write: () => Promise<void>) => {
    try {
      await write();
    } catch (err) {
      if (!(err instanceof Taken)) throw err;
      res.status(409).json({ error: err.message });
    }
  };

  router.get("/v1/company", authenticate, async (_req, res) => {
    const company = await repo.get(res.locals.apiKeyId!);
    if (!company) return void res.status(404).json({ error: "The company is not set up yet" });
    res.json(company);
  });
  router.put("/v1/company", authenticate, json, async (req, res) => {
    const company = CompanyBody.parse(req.body);
    await orConflict(res, async () => {
      await repo.save(res.locals.apiKeyId!, company);
      res.json(company);
    });
  });

  router.get("/v1/employees", authenticate, async (req, res) => {
    const { limit, offset } = PageQuery.parse(req.query);
    res.json(await repo.employees(res.locals.apiKeyId!, limit, offset));
  });
  router.post("/v1/employees", authenticate, json, async (req, res) => {
    const employee = EmployeeBody.parse(req.body);
    await orConflict(res, async () => void res.status(201).json(await repo.saveEmployee(res.locals.apiKeyId!, employee)));
  });
  router.delete("/v1/employees/:id", authenticate, async (req, res) => {
    if (!(await repo.deactivate(res.locals.apiKeyId!, IdParams.parse(req.params).id)))
      return void res.status(404).json({ error: "Employee not found" });
    res.status(204).end();
  });
  return router;
}
