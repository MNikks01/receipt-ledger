import type { Metadata } from "next";
import { apiGet, configured, ExportsSchema } from "@/lib/api";
import { day, euros, plural } from "@/lib/format";
import { ExportForm } from "../forms";
import { Empty, NeedsKey, pageOf, Pages, Table, Td } from "../ui";

export const metadata: Metadata = { title: "Exports" };
const PAGE = 20;

export default async function Exports({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const page = pageOf((await searchParams).page);
  const data = await apiGet(`/v1/exports?limit=${PAGE}&offset=${(page - 1) * PAGE}`, ExportsSchema);
  const { pending, exports, total } = data ?? { pending: { entries: 0, total: 0, vat: 0 }, exports: [], total: 0 };
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Exports</h1>
      <section className="space-y-3">
        <p className="text-sm">
          {pending.entries
            ? `${plural(pending.entries, "new entry", "new entries")}: ${euros(pending.total)} to pay back, ${euros(pending.vat)} of VAT to deduct.`
            : "Every approved receipt has been exported."}
        </p>
        {pending.entries ? <ExportForm /> : null}
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          A tab-separated file with the 18 columns of the French FEC. An entry goes into one file only, so importing each file once books
          nothing twice.
        </p>
      </section>
      <Table
        head={["Export", "Entries", "To pay back", "VAT", ""]}
        {...(exports.length ? {} : { empty: <Empty cols={5}>No exports yet.</Empty> })}
      >
        {exports.map((x) => (
          <tr key={x.id}>
            <Td className="whitespace-nowrap">{day(x.createdAt)}</Td>
            <Td className="tabular-nums">{x.entries}</Td>
            <Td className="tabular-nums">{euros(x.total)}</Td>
            <Td className="tabular-nums">{euros(x.vat)}</Td>
            <Td>
              <a href={`/exports/${x.id}/file`} download className="underline">
                Download
              </a>
            </Td>
          </tr>
        ))}
      </Table>
      <Pages page={page} size={PAGE} total={total} href={(p) => `/exports?page=${p}`} />
    </div>
  );
}
