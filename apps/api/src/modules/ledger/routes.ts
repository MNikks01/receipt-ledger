import { Router, type RequestHandler } from "express";
import { IdParams, PageQuery } from "../../lib/params.js";
import type { CompanyRepository } from "../company/repository.js";
import { ledgerFile } from "./entry.js";
import type { LedgerRepository } from "./repository.js";

export function ledgerRoutes(deps: { repo: LedgerRepository; companies: CompanyRepository; authenticate: RequestHandler }): Router {
  const { repo, companies, authenticate } = deps;
  const router = Router();

  router.get("/v1/exports", authenticate, async (req, res) => {
    const { limit, offset } = PageQuery.parse(req.query);
    const [pending, page] = await Promise.all([repo.pending(res.locals.apiKeyId!), repo.exports(res.locals.apiKeyId!, limit, offset)]);
    res.json({ pending, ...page });
  });

  router.post("/v1/exports", authenticate, async (_req, res) => {
    const id = await repo.create(res.locals.apiKeyId!);
    if (id === null) return void res.status(409).json({ error: "There is nothing new to export" });
    res.status(201).json({ id });
  });

  router.get("/v1/exports/:id/file", authenticate, async (req, res) => {
    const { id } = IdParams.parse(req.params);
    const [entries, company] = await Promise.all([repo.entries(res.locals.apiKeyId!, id), companies.get(res.locals.apiKeyId!)]);
    if (!entries.length || !company) return void res.status(404).json({ error: "Export not found" });
    res.attachment(`${company.siren}-notes-de-frais-${id}.txt`).type("text/plain; charset=utf-8").send(ledgerFile(entries));
  });
  return router;
}
