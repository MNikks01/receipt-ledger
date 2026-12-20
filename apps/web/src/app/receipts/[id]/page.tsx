import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { apiGet, CategoriesSchema, configured, Id, ReceiptDetailSchema, type Reason } from "@/lib/api";
import { day, euros } from "@/lib/format";
import { ApproveForm, AutoRefresh, ReceiptForm, RejectForm } from "../../forms";
import { NeedsKey, StatusBadge, Table, Td } from "../../ui";

export const metadata: Metadata = { title: "Receipt" };
const READ_BY = { claude: "Read by Claude", ocr: "Read by OCR on this server", person: "Completed by a person" };
const WHY: Record<Reason, string> = {
  all: "All of the VAT is deductible.",
  fuel: "80% of the VAT on fuel is deductible for a passenger vehicle.",
  no_vat: "No VAT is shown on this receipt.",
  card_slip: "A card slip does not show VAT, so none is deducted. Ask for the receipt.",
  excluded: "VAT on hotel nights of staff and on the transport of people is not deductible.",
  write_name: "The receipt does not name the company, so no VAT is deducted. The customer may write the name and address on it.",
  needs_invoice: "The receipt does not name the company, so no VAT is deducted. An invoice in the company's name is needed.",
};

export default async function Receipt({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  const [receipt, categories] = id.success
    ? await Promise.all([apiGet(`/v1/receipts/${id.data}`, ReceiptDetailSchema), apiGet("/v1/categories", CategoriesSchema)])
    : [null, null];
  if (!receipt || !categories) notFound();
  const src = `/receipts/${receipt.id}/file`;
  const open = receipt.status === "review";
  const { deduction } = receipt;
  return (
    <div className="space-y-6">
      {receipt.status === "queued" ? <AutoRefresh seconds={2} /> : null}
      <div className="space-y-2">
        <h1 className="text-2xl font-semibold break-words">{receipt.supplier ?? `Receipt ${receipt.id}`}</h1>
        <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-600 dark:text-zinc-400">
          <StatusBadge status={receipt.status} />
          <span>From {receipt.employee}</span>
          {receipt.readBy ? <span>{READ_BY[receipt.readBy]}</span> : null}
          {receipt.entryNumber ? <span>Entry NDF{String(receipt.entryNumber).padStart(6, "0")}</span> : null}
        </p>
        {receipt.note ? <p className="text-sm break-words">Note: {receipt.note}</p> : null}
        {receipt.rejectReason ? <p className="text-sm break-words">Rejected: {receipt.rejectReason}</p> : null}
        {receipt.messageError ? (
          <p className="text-sm text-amber-900 dark:text-amber-300">The last WhatsApp reply was not sent: {receipt.messageError}</p>
        ) : null}
        {open ? (
          <ul className="text-sm text-amber-900 dark:text-amber-300">
            {receipt.problems.map((p) => (
              <li key={p}>{p}.</li>
            ))}
            {receipt.duplicates.map((d) => (
              <li key={d}>
                Looks like{" "}
                <Link href={`/receipts/${d}`} className="underline">
                  receipt {d}
                </Link>
                .
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <section className="space-y-2">
          <h2 className="font-semibold">What the employee sent</h2>
          {receipt.fileType?.startsWith("image/") ? (
            <img
              src={src}
              alt="The receipt"
              className="max-h-[42rem] w-full rounded-lg border border-zinc-200 object-contain dark:border-zinc-800"
            />
          ) : receipt.fileType ? (
            <a href={src} className="text-sm underline">
              Open the PDF
            </a>
          ) : (
            <p className="text-sm">{receipt.status === "queued" ? "The photo is being read." : "There is no file."}</p>
          )}
        </section>
        <div className="space-y-6">
          {receipt.lines.length ? (
            <section className="space-y-3">
              <h2 className="font-semibold">{open ? "The entry" : "What was booked"}</h2>
              <Table head={["Account", "Debit", "Credit"]}>
                {receipt.lines.map((l) => (
                  <tr key={l.account}>
                    <Td>
                      <span className="tabular-nums">{l.account}</span>
                      <span className="block text-xs text-zinc-600 dark:text-zinc-400">{l.accountName}</span>
                    </Td>
                    <Td className="tabular-nums">{l.debit ? euros(l.debit) : ""}</Td>
                    <Td className="tabular-nums">{l.credit ? euros(l.credit) : ""}</Td>
                  </tr>
                ))}
              </Table>
              {deduction ? (
                <p className="text-sm">
                  {WHY[deduction.reason]}
                  {deduction.recoverable ? <strong> {euros(deduction.recoverable)} can still be saved.</strong> : null}
                </p>
              ) : null}
            </section>
          ) : null}
          {open && deduction ? <ApproveForm id={receipt.id} duplicate={receipt.duplicates.length > 0} /> : null}
          {open ? (
            <section className="space-y-2">
              <h2 className="font-semibold">What was read</h2>
              <ReceiptForm
                key={JSON.stringify([receipt.supplier, receipt.total, receipt.vat])}
                receipt={receipt}
                categories={categories.categories}
              />
              <RejectForm id={receipt.id} />
            </section>
          ) : receipt.issuedOn ? (
            <p className="text-sm">
              {day(receipt.issuedOn)}, {receipt.total === null ? "" : euros(receipt.total)}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
