import type { Metadata } from "next";
import { apiGet, CompanySchema, configured, EmployeesSchema } from "@/lib/api";
import { quiet } from "@/lib/styles";
import { deactivateEmployee } from "../actions";
import { CompanyForm, EmployeeForm } from "../forms";
import { Empty, NeedsKey, pageOf, Pages, Table, Td } from "../ui";

export const metadata: Metadata = { title: "Settings" };
const PAGE = 50;

export default async function Settings({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const page = pageOf((await searchParams).page);
  const [company, people] = await Promise.all([
    apiGet("/v1/company", CompanySchema),
    apiGet(`/v1/employees?limit=${PAGE}&offset=${(page - 1) * PAGE}`, EmployeesSchema),
  ]);
  const { employees, total } = people ?? { employees: [], total: 0 };
  return (
    <div className="space-y-8">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <section className="space-y-2">
        <h2 className="font-semibold">Company</h2>
        <CompanyForm company={company} />
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Employees</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Only these numbers can send receipts; messages from any other number are dropped without an answer. Saving a number again updates
          it.
        </p>
        <EmployeeForm />
        <Table
          head={["Name", "WhatsApp", "Code", "Vehicle", ""]}
          {...(employees.length ? {} : { empty: <Empty cols={5}>No employees yet.</Empty> })}
        >
          {employees.map((e) => (
            <tr key={e.id}>
              <Td>{e.name}</Td>
              <Td className="whitespace-nowrap tabular-nums">+{e.phone}</Td>
              <Td>{e.code}</Td>
              <Td>{e.vehicle === "utility" ? "Utility" : "Passenger"}</Td>
              <Td>
                {e.active ? (
                  <form action={deactivateEmployee}>
                    <input type="hidden" name="id" value={e.id} />
                    <button className={quiet} aria-label={`Remove ${e.name}`}>
                      Remove
                    </button>
                  </form>
                ) : (
                  "Removed"
                )}
              </Td>
            </tr>
          ))}
        </Table>
        <Pages page={page} size={PAGE} total={total} href={(p) => `/settings?page=${p}`} />
      </section>
    </div>
  );
}
