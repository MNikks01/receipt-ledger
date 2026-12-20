import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { Inbound } from "./webhook.js";
import { HELP, NOTED } from "./texts.js";

export type IntakeResult = "receipt" | "replacement" | "note" | "help" | "duplicate" | "unknown";

export class IntakeRepository {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Stores one message: a photo is a new receipt, or takes the place of the one it replies to; a text is a note on the receipt
   * it replies to, or on the last one. People who are not employees get no answer, so strangers learn nothing.
   */
  async receive(m: Inbound): Promise<IntakeResult> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<{ company: string; employee: string }>(
        `SELECT c.api_key_id AS company, e.id AS employee FROM companies c JOIN employees e ON e.api_key_id = c.api_key_id
         WHERE c.wa_phone_number_id = $1 AND e.phone = $2 AND e.active`,
        [m.phoneNumberId, m.from],
      );
      if (!rows[0]) return "unknown";
      const { company, employee } = rows[0];
      const seen = await db.query("INSERT INTO inbound (api_key_id, wa_message_id) VALUES ($1, $2) ON CONFLICT DO NOTHING", [
        company,
        m.messageId,
      ]);
      if (!seen.rowCount) return "duplicate";

      // A reply points at the employee's own photo or at our answer to it.
      const { rows: open } = await db.query<{ id: string }>(
        `SELECT id FROM receipts WHERE employee_id = $1 AND status IN ('queued', 'review') AND ($2::text IS NULL OR wa_message_id = $2
           OR id = (SELECT receipt_id FROM outbox WHERE api_key_id = $3 AND provider_id = $2 LIMIT 1))
         ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [employee, m.replyTo, company],
      );
      const target = open[0]?.id;
      const say = (body: string, receipt: string | null) =>
        db.query("INSERT INTO outbox (api_key_id, receipt_id, to_phone, body) VALUES ($1, $2, $3, $4)", [company, receipt, m.from, body]);

      if (m.mediaId) {
        const replaced = m.replyTo && target ? target : null;
        // The new photo keeps what the employee had already explained.
        await db.query(
          `INSERT INTO receipts (api_key_id, employee_id, wa_message_id, media_id, note)
           VALUES ($1, $2, $3, $4, CASE WHEN $5 = '' THEN coalesce((SELECT note FROM receipts WHERE id = $6), '') ELSE $5 END)`,
          [company, employee, m.messageId, m.mediaId, m.text, replaced],
        );
        if (!replaced) return "receipt";
        await db.query("UPDATE receipts SET status = 'replaced' WHERE id = $1", [replaced]);
        return "replacement";
      }
      if (m.text && target) {
        await db.query("UPDATE receipts SET note = left(CASE WHEN note = '' THEN $2 ELSE note || ' / ' || $2 END, 1000) WHERE id = $1", [
          target,
          m.text,
        ]);
        await say(NOTED, target);
        return "note";
      }
      await say(HELP, null);
      return "help";
    });
  }
}
