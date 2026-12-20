import { Router, type RequestHandler } from "express";
import type { Metrics } from "../../lib/metrics.js";
import type { IntakeRepository } from "./intake.js";
import { inboundMessages, verifySignature, WebhookPayload } from "./webhook.js";

export interface WhatsAppRouteDeps {
  intake: IntakeRepository;
  metrics: Metrics;
  /** Unset: the webhook answers 503, so nothing unsigned is ever accepted. */
  appSecret?: string | undefined;
  verifyToken?: string | undefined;
  json: RequestHandler;
}

/**
 * The WhatsApp Cloud API webhook. GET is Meta's subscription handshake. POST must carry a valid signature; each message is
 * stored and the webhook answers at once, because Meta sends again after anything but a quick 200.
 */
export function whatsappRoutes(d: WhatsAppRouteDeps): Router {
  const router = Router();

  router.get("/webhooks/whatsapp", (req, res) => {
    const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
    if (!d.verifyToken) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (mode !== "subscribe" || token !== d.verifyToken || typeof challenge !== "string" || !/^[\w-]{1,200}$/.test(challenge))
      return void res.status(403).json({ error: "Verification failed" });
    res.type("text/plain").send(challenge);
  });

  router.post("/webhooks/whatsapp", d.json, async (req, res) => {
    if (!d.appSecret) return void res.status(503).json({ error: "WhatsApp is not configured" });
    if (!verifySignature(req.rawBody, req.header("x-hub-signature-256"), d.appSecret))
      return void res.status(401).json({ error: "Invalid signature" });
    const parsed = WebhookPayload.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "Unrecognised payload" });
    const results: string[] = [];
    for (const m of inboundMessages(parsed.data)) {
      const result = await d.intake.receive(m);
      d.metrics.whatsapp.inc({ direction: "in", status: result });
      if (result === "unknown") req.log.warn({ phoneNumberId: m.phoneNumberId }, "WhatsApp message from an unknown number or company");
      results.push(result);
    }
    res.json({ results });
  });

  return router;
}
