import type pg from "pg";
import type { Vehicle } from "../ledger/vat.js";

export interface Company {
  name: string;
  siren: string;
  waPhoneNumberId: string | null;
  employeeAccount: string;
}
export interface Employee {
  id: number;
  name: string;
  phone: string;
  code: string;
  vehicle: Vehicle;
  active: boolean;
}
export type NewEmployee = Omit<Employee, "id" | "active">;

/** A value that another row already has; the message says which. */
export class Taken extends Error {}
const TAKEN = {
  companies_wa_phone_number_id_key: "Another company already uses this WhatsApp number",
  employees_api_key_id_code_key: "Another employee already has this code",
};
const orTaken = (err: unknown): never => {
  if (typeof err === "object" && err !== null && "constraint" in err && typeof err.constraint === "string" && err.constraint in TAKEN)
    throw new Taken(TAKEN[err.constraint as keyof typeof TAKEN]);
  throw err;
};
const EMPLOYEE = "id::int, name, phone, code, vehicle, active";

export class CompanyRepository {
  constructor(private readonly pool: pg.Pool) {}

  async get(apiKeyId: number): Promise<Company | undefined> {
    const { rows } = await this.pool.query<Company>(
      `SELECT name, siren, wa_phone_number_id AS "waPhoneNumberId", employee_account AS "employeeAccount" FROM companies WHERE api_key_id = $1`,
      [apiKeyId],
    );
    return rows[0];
  }

  async save(apiKeyId: number, c: Company): Promise<void> {
    await this.pool
      .query(
        `INSERT INTO companies (api_key_id, name, siren, wa_phone_number_id, employee_account) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (api_key_id) DO UPDATE SET name = excluded.name, siren = excluded.siren,
           wa_phone_number_id = excluded.wa_phone_number_id, employee_account = excluded.employee_account`,
        [apiKeyId, c.name, c.siren, c.waPhoneNumberId, c.employeeAccount],
      )
      .catch(orTaken);
  }

  /** The phone number identifies the employee: adding the same one again updates and reactivates them, so a retry is safe. */
  async saveEmployee(apiKeyId: number, e: NewEmployee): Promise<Employee> {
    const res = await this.pool
      .query<Employee>(
        `INSERT INTO employees (api_key_id, name, phone, code, vehicle) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (api_key_id, phone) DO UPDATE SET name = excluded.name, code = excluded.code, vehicle = excluded.vehicle, active = true
         RETURNING ${EMPLOYEE}`,
        [apiKeyId, e.name, e.phone, e.code, e.vehicle],
      )
      .catch(orTaken);
    return res.rows[0]!;
  }

  async employees(apiKeyId: number, limit: number, offset: number): Promise<{ employees: Employee[]; total: number }> {
    const [{ rows }, count] = await Promise.all([
      this.pool.query<Employee>(
        `SELECT ${EMPLOYEE} FROM employees WHERE api_key_id = $1 ORDER BY active DESC, name, id LIMIT $2 OFFSET $3`,
        [apiKeyId, limit, offset],
      ),
      this.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM employees WHERE api_key_id = $1", [apiKeyId]),
    ]);
    return { employees: rows, total: count.rows[0]!.n };
  }

  /** Their receipts stay; new messages from their number are ignored. */
  async deactivate(apiKeyId: number, id: number): Promise<boolean> {
    const { rowCount } = await this.pool.query("UPDATE employees SET active = false WHERE id = $1 AND api_key_id = $2", [id, apiKeyId]);
    return Boolean(rowCount);
  }
}
