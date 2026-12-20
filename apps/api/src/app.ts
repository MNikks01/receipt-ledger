import express from "express";
import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { CompanyRepository } from "./modules/company/repository.js";
import { companyRoutes } from "./modules/company/routes.js";
import { healthRoutes } from "./modules/health/routes.js";
import { LedgerRepository } from "./modules/ledger/repository.js";
import { ledgerRoutes } from "./modules/ledger/routes.js";
import { ReceiptRepository } from "./modules/receipts/repository.js";
import { receiptRoutes } from "./modules/receipts/routes.js";
import { IntakeRepository } from "./modules/whatsapp/intake.js";
import { whatsappRoutes } from "./modules/whatsapp/routes.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in the domain files, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
    redact: ['req.headers["x-hub-signature-256"]'],
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  const limit = perMinute(config.UPLOAD_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`);
  const companies = new CompanyRepository(pool);

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  // Before the limit per address: Meta sends every company's messages from a few addresses, and each one must be signed.
  app.use(
    whatsappRoutes({
      intake: new IntakeRepository(pool),
      metrics,
      appSecret: config.WHATSAPP_APP_SECRET,
      verifyToken: config.WHATSAPP_VERIFY_TOKEN,
      json: express.json({ limit: "256kb", verify: (req, _res, buf) => void (req.rawBody = buf) }),
    }),
  );
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(companyRoutes({ repo: companies, authenticate }));
  app.use(receiptRoutes({ repo: new ReceiptRepository(pool), companies, authenticate, limit }));
  app.use(ledgerRoutes({ repo: new LedgerRepository(pool), companies, authenticate }));
  return finish(app);
}
