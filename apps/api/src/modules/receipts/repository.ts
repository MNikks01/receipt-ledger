import type pg from "pg";
import type { PageQuery } from "../../lib/params.js";
import { transaction } from "../../lib/tx.js";
import type { Entry } from "../ledger/entry.js";
import { deduct, type Deduction, type Vehicle } from "../ledger/vat.js";
import { rejectedText } from "../whatsapp/texts.js";
import type { FileType } from "./files.js";
import { CATEGORIES, isComplete, problemsOf, type Reading } from "./reading.js";

export const STATUSES = ["queued", "review", "approved", "rejected", "replaced"] as const;
export type Status = (typeof STATUSES)[number];
export type ReadBy = "claude" | "ocr" | "person";

export interface ReceiptJob {
  id: number;
  attempts: number;
  mediaId: string | null;
  file: Buffer | null;
  fileType: FileType | null;
  note: string;
  /** Null until the company is set up: then no receipt names it. */
  company: string | null;
  vehicle: Vehicle;
}
export interface StoredReceipt extends Reading {
  id: number;
  status: Status;
  problems: string[];
  readBy: ReadBy | null;
  note: string;
  createdAt: string;
  employee: string;
  vehicle: Vehicle;
  fileType: FileType | null;
  rejectReason: string | null;
  /** Earlier receipts with the same file, or with the same supplier, day and total. */
  duplicates: number[];
  entryNumber: number | null;
  /** Why the last message to the employee was not delivered to WhatsApp. */
  messageError: string | null;
}
export interface Outcome {
  problems: string[];
  readBy: ReadBy | null;
  reading: Reading;
  file: { data: Buffer; type: FileType; hash: string } | null;
  reply: string;
}
export type Decision = "ok" | "missing" | "not_open" | "incomplete" | "no_company" | "duplicate";

const COLUMNS = `r.id::int, r.status, r.problems, r.read_by AS "readBy", r.note, r.created_at AS "createdAt", e.name AS employee, e.vehicle,
  r.file_type AS "fileType", r.reject_reason AS "rejectReason", coalesce(r.kind, 'receipt') AS kind, r.supplier, r.issued_on::text AS "issuedOn",
  r.category, r.total, r.vat, r.customer,
  (SELECT number FROM entries n WHERE n.receipt_id = r.id) AS "entryNumber",
  (SELECT error FROM outbox o WHERE o.receipt_id = r.id ORDER BY o.id DESC LIMIT 1) AS "messageError"`;
// Older copies, and for an open receipt also a newer one that is already booked: it may have been approved before this one was corrected.
const DUPLICATES = `ARRAY(SELECT d.id::int FROM receipts d WHERE d.api_key_id = r.api_key_id AND d.status NOT IN ('rejected', 'replaced')
  AND (d.id < r.id OR (d.id > r.id AND d.status = 'approved' AND r.status = 'review'))
  AND (d.file_hash = r.file_hash OR (d.issued_on = r.issued_on AND d.total = r.total AND lower(d.supplier) = lower(r.supplier)))
  ORDER BY d.id LIMIT 5) AS duplicates`;
type Row = Omit<StoredReceipt, "createdAt"> & { createdAt: Date };
const toReceipt = (r: Row): StoredReceipt => ({ ...r, createdAt: r.createdAt.toISOString() });

const SET = `kind = $3, supplier = $4, issued_on = $5, category = $6, total = $7, vat = $8, customer = $9, problems = $10, read_by = $11`;
const values = (r: Reading, problems: string[], readBy: ReadBy | null) => [
  r.kind,
  r.supplier,
  r.issuedOn,
  r.category,
  r.total,
  JSON.stringify(r.vat),
  r.customer,
  problems,
  readBy,
];

export class ReceiptRepository {
  constructor(private readonly pool: pg.Pool) {}

  /** Null if the employee does not exist. The same file for the same employee is the same receipt, so an upload can be retried. */
  async create(
    apiKeyId: number,
    r: { employeeId: number; file: Buffer; type: FileType; hash: string; note: string },
  ): Promise<{ id: number; created: boolean } | null> {
    return transaction(this.pool, async (db) => {
      // The lock makes two identical uploads wait for each other.
      const employee = await db.query("SELECT 1 FROM employees WHERE id = $1 AND api_key_id = $2 AND active FOR UPDATE", [
        r.employeeId,
        apiKeyId,
      ]);
      if (!employee.rowCount) return null;
      const { rows: same } = await db.query<{ id: number }>(
        `SELECT id::int FROM receipts WHERE api_key_id = $1 AND file_hash = $2 AND employee_id = $3 AND status IN ('queued', 'review') LIMIT 1`,
        [apiKeyId, r.hash, r.employeeId],
      );
      if (same[0]) return { id: same[0].id, created: false };
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO receipts (api_key_id, employee_id, file, file_type, file_hash, note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::int`,
        [apiKeyId, r.employeeId, r.file, r.type, r.hash, r.note],
      );
      return { id: rows[0]!.id, created: true };
    });
  }

  async claim(limit: number, leaseMs: number): Promise<ReceiptJob[]> {
    const { rows } = await this.pool.query<ReceiptJob>(
      `WITH due AS (
         SELECT id FROM receipts WHERE status = 'queued' AND run_after <= now() ORDER BY run_after LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       UPDATE receipts r SET run_after = now() + make_interval(secs => $2::float8 / 1000), attempts = r.attempts + 1
       FROM due, employees e WHERE r.id = due.id AND e.id = r.employee_id
       RETURNING r.id::int, r.attempts, r.media_id AS "mediaId", r.file, r.file_type AS "fileType", r.note, e.vehicle,
         (SELECT name FROM companies c WHERE c.api_key_id = r.api_key_id) AS company`,
      [limit, leaseMs],
    );
    return rows;
  }

  /** Stores the reading once, with the answer to an employee who wrote on WhatsApp. A worker that lost its lease changes nothing. */
  async finish(job: ReceiptJob, o: Outcome): Promise<boolean> {
    return transaction(this.pool, async (db) => {
      const { rowCount } = await db.query(
        `UPDATE receipts SET ${SET}, status = 'review', file = coalesce($12, file), file_type = coalesce($13, file_type),
           file_hash = coalesce($14, file_hash) WHERE id = $1 AND attempts = $2 AND status = 'queued'`,
        [
          job.id,
          job.attempts,
          ...values(o.reading, o.problems, o.readBy),
          o.file?.data ?? null,
          o.file?.type ?? null,
          o.file?.hash ?? null,
        ],
      );
      if (!rowCount) return false;
      await notify(db, job.id, o.reply);
      return true;
    });
  }

  async retry(job: ReceiptJob, inMs: number): Promise<void> {
    await this.pool.query(
      "UPDATE receipts SET run_after = now() + make_interval(secs => $3::float8 / 1000) WHERE id = $1 AND status = 'queued' AND attempts = $2",
      [job.id, job.attempts, inMs],
    );
  }

  async list(apiKeyId: number, page: PageQuery, status?: Status): Promise<{ receipts: StoredReceipt[]; total: number }> {
    const [{ rows }, count] = await Promise.all([
      this.pool.query<Row>(
        `SELECT ${COLUMNS}, ${DUPLICATES} FROM receipts r JOIN employees e ON e.id = r.employee_id
         WHERE r.api_key_id = $1 ${status ? "AND r.status = $4" : ""} ORDER BY r.id DESC LIMIT $2 OFFSET $3`,
        [apiKeyId, page.limit, page.offset, ...(status ? [status] : [])],
      ),
      this.pool.query<{ n: number }>(`SELECT count(*)::int AS n FROM receipts WHERE api_key_id = $1 ${status ? "AND status = $2" : ""}`, [
        apiKeyId,
        ...(status ? [status] : []),
      ]),
    ]);
    return { receipts: rows.map(toReceipt), total: count.rows[0]!.n };
  }

  async get(apiKeyId: number, id: number): Promise<StoredReceipt | undefined> {
    return find(this.pool, apiKeyId, id);
  }

  /** What was booked for a receipt, as the ledger holds it. */
  async entry(apiKeyId: number, id: number): Promise<Omit<Entry, "receiptId" | "receiptDate" | "approvedOn" | "label"> | undefined> {
    const { rows } = await this.pool.query<Omit<Entry, "receiptId" | "receiptDate" | "approvedOn" | "label">>(
      `SELECT number, expense_account AS "expenseAccount", total, vat, employee_account AS "employeeAccount", employee_code AS "employeeCode",
         employee_name AS "employeeName" FROM entries WHERE receipt_id = $1 AND api_key_id = $2`,
      [id, apiKeyId],
    );
    return rows[0];
  }

  async file(apiKeyId: number, id: number): Promise<{ data: Buffer; type: FileType } | undefined> {
    const { rows } = await this.pool.query<{ data: Buffer; type: FileType }>(
      "SELECT file AS data, file_type AS type FROM receipts WHERE id = $1 AND api_key_id = $2 AND file IS NOT NULL",
      [id, apiKeyId],
    );
    return rows[0];
  }

  /** What a person read on the photo. Only while the receipt waits for approval. */
  async correct(apiKeyId: number, id: number, reading: Reading): Promise<boolean> {
    const { rowCount } = await this.pool.query(`UPDATE receipts SET ${SET} WHERE id = $1 AND api_key_id = $2 AND status = 'review'`, [
      id,
      apiKeyId,
      ...values(reading, [], "person"),
    ]);
    return Boolean(rowCount);
  }

  /** Books the receipt. The company row is locked, so numbers have no gaps and two copies cannot be approved at the same moment. */
  async approve(apiKeyId: number, id: number, o: { today: string; allowDuplicate: boolean }): Promise<Decision> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<{ name: string; employeeAccount: string; number: number }>(
        `SELECT name, employee_account AS "employeeAccount", next_entry AS number FROM companies WHERE api_key_id = $1 FOR UPDATE`,
        [apiKeyId],
      );
      const locked = await db.query("SELECT 1 FROM receipts WHERE id = $1 AND api_key_id = $2 FOR UPDATE", [id, apiKeyId]);
      const receipt = locked.rowCount ? await find(db, apiKeyId, id) : undefined;
      if (!receipt) return "missing";
      if (receipt.status !== "review") return "not_open";
      const company = rows[0];
      if (!company) return "no_company";
      if (!isComplete(receipt) || receipt.problems.length || problemsOf(receipt, o.today).length) return "incomplete";
      if (receipt.duplicates.length && !o.allowDuplicate) return "duplicate";
      const deduction = deduct(receipt, company.name, receipt.vehicle);
      await db.query(
        `INSERT INTO entries (api_key_id, number, receipt_id, receipt_date, approved_on, label, expense_account, total, vat, employee_account,
           employee_code, employee_name)
         SELECT $1, $2, r.id, r.issued_on, $4, $5, $6, r.total, $7, $8, e.code, e.name
         FROM receipts r JOIN employees e ON e.id = r.employee_id WHERE r.id = $3`,
        [
          apiKeyId,
          company.number,
          id,
          o.today,
          `${receipt.supplier} - ${CATEGORIES[receipt.category].label}`,
          CATEGORIES[receipt.category].account,
          deduction.vat,
          company.employeeAccount,
        ],
      );
      await db.query("UPDATE companies SET next_entry = next_entry + 1 WHERE api_key_id = $1", [apiKeyId]);
      await db.query("UPDATE receipts SET status = 'approved' WHERE id = $1", [id]);
      return "ok";
    });
  }

  async reject(apiKeyId: number, id: number, reason: string): Promise<Decision> {
    return transaction(this.pool, async (db) => {
      const { rows } = await db.query<Pick<Reading, "supplier" | "total" | "issuedOn">>(
        `UPDATE receipts SET status = 'rejected', reject_reason = $3 WHERE id = $1 AND api_key_id = $2 AND status = 'review'
         RETURNING supplier, total, issued_on::text AS "issuedOn"`,
        [id, apiKeyId, reason],
      );
      if (!rows[0]) return (await find(db, apiKeyId, id)) ? "not_open" : "missing";
      await notify(db, id, rejectedText(rows[0], reason));
      return "ok";
    });
  }

  async backlog(): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM receipts WHERE status = 'queued' AND run_after <= now()",
    );
    return rows[0]!.n;
  }
}

async function find(db: pg.Pool | pg.PoolClient, apiKeyId: number, id: number): Promise<StoredReceipt | undefined> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLUMNS}, ${DUPLICATES} FROM receipts r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1 AND r.api_key_id = $2`,
    [id, apiKeyId],
  );
  return rows[0] && toReceipt(rows[0]);
}

/** Only for receipts that came by WhatsApp: nobody else asked for an answer there. */
const notify = (db: pg.PoolClient, receiptId: number, body: string) =>
  db.query(
    `INSERT INTO outbox (api_key_id, receipt_id, to_phone, body)
     SELECT r.api_key_id, r.id, e.phone, $2 FROM receipts r JOIN employees e ON e.id = r.employee_id WHERE r.id = $1 AND r.wa_message_id IS NOT NULL`,
    [receiptId, body],
  );

/** What approving now would deduct; null while something is missing. */
export const previewOf = (r: StoredReceipt, company: string | null): Deduction | null =>
  isComplete(r) && !r.problems.length ? deduct(r, company ?? "", r.vehicle) : null;
