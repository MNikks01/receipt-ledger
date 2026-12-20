import Link from "next/link";
import { apiGet, CategoriesSchema, configured, EmployeesSchema, ReceiptListSchema, STATUSES } from "@/lib/api";
import { day, euros } from "@/lib/format";
import { AutoRefresh, UploadForm } from "./forms";
import { Empty, NeedsKey, pageOf, Pages, StatusBadge, Table, Td } from "./ui";

const PAGE = 20;
const FILTERS = [
  ["", "All"],
  ["review", "To approve"],
  ["approved", "Booked"],
  ["rejected", "Rejected"],
] as const;

export default async function Receipts({ searchParams }: { searchParams: Promise<{ page?: string; status?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const q = await searchParams;
  const page = pageOf(q.page);
  const status = STATUSES.find((s) => s === q.status) ?? "";
  const filter = status ? `&status=${status}` : "";
  const [list, people, categories] = await Promise.all([
    apiGet(`/v1/receipts?limit=${PAGE}&offset=${(page - 1) * PAGE}${filter}`, ReceiptListSchema),
    apiGet("/v1/employees?limit=100", EmployeesSchema),
    apiGet("/v1/categories", CategoriesSchema),
  ]);
  const { receipts, total } = list ?? { receipts: [], total: 0 };
  const employees = (people?.employees ?? []).filter((e) => e.active);
  const label = (id: string | null) => categories?.categories.find((c) => c.id === id)?.label;
  return (
    <div className="space-y-6">
      {receipts.some((r) => r.status === "queued") ? <AutoRefresh seconds={2} /> : null}
      <h1 className="text-2xl font-semibold">Receipts</h1>
      {employees.length ? (
        <details className="text-sm">
          <summary className="cursor-pointer">Add a receipt by hand</summary>
          <div className="pt-2">
            <UploadForm employees={employees} />
          </div>
        </details>
      ) : (
        <p className="text-sm">
          Start in{" "}
          <Link href="/settings" className="underline">
            Settings
          </Link>
          : enter your company and the employees who send receipts.
        </p>
      )}
      <nav aria-label="Filter" className="flex gap-4 text-sm">
        {FILTERS.map(([value, text]) => (
          <Link
            key={text}
            href={value ? `/?status=${value}` : "/"}
            aria-current={value === status ? "page" : undefined}
            className={value === status ? "font-semibold" : "text-zinc-600 hover:underline dark:text-zinc-400"}
          >
            {text}
          </Link>
        ))}
      </nav>
      <Table
        head={["Receipt", "Employee", "Date", "Total", "Status"]}
        {...(receipts.length ? {} : { empty: <Empty cols={5}>No receipts here.</Empty> })}
      >
        {receipts.map((r) => (
          <tr key={r.id}>
            <Td className="min-w-44 break-words">
              <Link href={`/receipts/${r.id}`} className="font-medium underline-offset-2 hover:underline">
                {r.supplier ?? `Receipt ${r.id}`}
              </Link>
              <span className="block text-xs text-zinc-600 dark:text-zinc-400">{label(r.category) ?? "Kind not known"}</span>
            </Td>
            <Td>{r.employee}</Td>
            <Td className="whitespace-nowrap">{r.issuedOn ? day(r.issuedOn) : "?"}</Td>
            <Td className="whitespace-nowrap tabular-nums">{r.total === null ? "?" : euros(r.total)}</Td>
            <Td>
              <StatusBadge status={r.status} />
              {r.status === "review"
                ? [...r.problems, ...(r.duplicates.length ? ["Possible duplicate"] : [])].map((p) => (
                    <span key={p} className="mt-1 block text-xs text-zinc-600 dark:text-zinc-400">
                      {p}
                    </span>
                  ))
                : null}
            </Td>
          </tr>
        ))}
      </Table>
      <Pages page={page} size={PAGE} total={total} href={(p) => `/?page=${p}${filter}`} />
    </div>
  );
}
