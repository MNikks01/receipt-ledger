import type pg from "pg";

export interface OutMessage {
  id: number;
  attempts: number;
  to: string;
  body: string;
  /** The company's WhatsApp Business number; null if none is set, so the message cannot be sent. */
  phoneNumberId: string | null;
}

/** Messages to employees: written with the change they report, sent by the worker. */
export class OutboxRepository {
  constructor(private readonly pool: pg.Pool) {}

  async claim(limit: number, leaseMs: number): Promise<OutMessage[]> {
    const { rows } = await this.pool.query<Omit<OutMessage, "id"> & { id: string }>(
      `WITH due AS (
         SELECT id FROM outbox WHERE status IN ('queued', 'sending') AND run_after <= now() ORDER BY run_after LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE outbox o SET status = 'sending', attempts = o.attempts + 1, run_after = now() + make_interval(secs => $2::float8 / 1000)
       FROM due WHERE o.id = due.id
       RETURNING o.id, o.attempts, o.to_phone AS "to", o.body,
         (SELECT wa_phone_number_id FROM companies c WHERE c.api_key_id = o.api_key_id) AS "phoneNumberId"`,
      [limit, leaseMs],
    );
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  }

  async done(id: number, status: "sent" | "skipped" | "failed", detail: { providerId?: string; error?: string }): Promise<void> {
    await this.pool.query("UPDATE outbox SET status = $2, provider_id = $3, error = $4 WHERE id = $1 AND status = 'sending'", [
      id,
      status,
      detail.providerId ?? null,
      detail.error ?? null,
    ]);
  }

  async retry(id: number, delayMs: number, error: string): Promise<void> {
    await this.pool.query(
      `UPDATE outbox SET status = 'queued', error = $3, run_after = now() + make_interval(secs => $2::float8 / 1000)
       WHERE id = $1 AND status = 'sending'`,
      [id, delayMs, error],
    );
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM outbox WHERE status IN ('queued', 'sending') AND run_after <= now()",
    );
    return rows[0]!.n;
  }
}
