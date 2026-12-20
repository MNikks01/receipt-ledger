import type pg from "pg";
import { transaction } from "../../lib/tx.js";
import type { Entry } from "./entry.js";

export interface Sums {
  entries: number;
  total: number;
  vat: number;
}
export interface Export extends Sums {
  id: number;
  createdAt: string;
}
const SUMS = "count(n.id)::int AS entries, coalesce(sum(n.total), 0)::float8 AS total, coalesce(sum(n.vat), 0)::float8 AS vat";

export class LedgerRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Approved entries that no file holds yet. */
  async pending(apiKeyId: number): Promise<Sums> {
    const { rows } = await this.pool.query<Sums>(`SELECT ${SUMS} FROM entries n WHERE api_key_id = $1 AND export_id IS NULL`, [apiKeyId]);
    return rows[0]!;
  }

  async exports(apiKeyId: number, limit: number, offset: number): Promise<{ exports: Export[]; total: number }> {
    const [{ rows }, count] = await Promise.all([
      this.pool.query<Omit<Export, "createdAt"> & { createdAt: Date }>(
        `SELECT x.id::int, x.created_at AS "createdAt", ${SUMS}
         FROM (SELECT id, created_at FROM exports WHERE api_key_id = $1 ORDER BY id DESC LIMIT $2 OFFSET $3) x JOIN entries n ON n.export_id = x.id
         GROUP BY x.id, x.created_at ORDER BY x.id DESC`,
        [apiKeyId, limit, offset],
      ),
      this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM exports WHERE api_key_id = $1", [apiKeyId]),
    ]);
    return { exports: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })), total: count.rows[0]!.n };
  }

  /** Puts every pending entry into one export. Null if there is none, so a second click makes no empty file. */
  async create(apiKeyId: number): Promise<number | null> {
    return transaction(this.pool, async (db) => {
      await db.query("SELECT 1 FROM companies WHERE api_key_id = $1 FOR UPDATE", [apiKeyId]);
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO exports (api_key_id) SELECT $1 WHERE EXISTS (SELECT 1 FROM entries WHERE api_key_id = $1 AND export_id IS NULL) RETURNING id::int`,
        [apiKeyId],
      );
      if (!rows[0]) return null;
      await db.query("UPDATE entries SET export_id = $2 WHERE api_key_id = $1 AND export_id IS NULL", [apiKeyId, rows[0].id]);
      return rows[0].id;
    });
  }

  async entries(apiKeyId: number, exportId: number): Promise<Entry[]> {
    const { rows } = await this.pool.query<Entry>(
      `SELECT number, receipt_id::int AS "receiptId", receipt_date::text AS "receiptDate", approved_on::text AS "approvedOn", label,
         expense_account AS "expenseAccount", total, vat, employee_account AS "employeeAccount", employee_code AS "employeeCode",
         employee_name AS "employeeName"
       FROM entries WHERE export_id = $2 AND api_key_id = $1 ORDER BY number`,
      [apiKeyId, exportId],
    );
    return rows;
  }
}
