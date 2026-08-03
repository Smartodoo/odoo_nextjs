import { notFound, redirect } from 'next/navigation';

import { formatDate } from '../../../../lib/date';
import { formatMoney } from '../../../../lib/money';
import { OdooApiError } from '../../../../lib/odoo';
import { fetchInvoice } from '../../../../lib/portal';

export default async function InvoiceDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let invoice;
  try {
    invoice = await fetchInvoice(Number(id));
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect(`/login?next=/account/invoices/${id}`);
    }
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <section data-testid="invoice-detail">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-medium tracking-tight" data-testid="document-name">{invoice.name}</h2>
          <p className="mt-1 text-sm opacity-70">
            {formatDate(invoice.invoice_date ?? null)}
            {' · '}
            <span className="capitalize" data-testid="document-status">{invoice.payment_state}</span>
          </p>
        </div>
        <a
          href={`/api/v1/portal/invoices/${invoice.id}/pdf`}
          data-testid="document-pdf"
          className="btn-theme-secondary px-4 py-2 text-sm"
        >
          Download PDF
        </a>
      </div>
      <div className="mt-6 overflow-hidden rounded-xl border border-hairline">
        <table className="w-full border-collapse text-sm">
          <tbody>
            {invoice.lines.map((line) => (
              <tr key={line.id} data-testid="document-line"
                className="border-b border-hairline last:border-b-0">
                <td className={`px-4 py-3 ${line.display_type ? 'text-xs font-medium uppercase tracking-wide opacity-60' : ''}`}>
                  {line.label}
                </td>
                <td className="px-4 py-3 text-right tabular-nums opacity-70">
                  {line.display_type ? '' : line.quantity}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">
                  {line.display_type ? '' : formatMoney(line.price_subtotal, invoice.currency)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-hairline">
            <tr>
              <td className="px-4 py-3 font-semibold">Total</td>
              <td />
              <td className="px-4 py-3 text-right font-semibold tabular-nums">
                <span data-testid="document-total">
                  {formatMoney(invoice.amount_total, invoice.currency)}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
