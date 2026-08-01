import { notFound, redirect } from 'next/navigation';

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
      <h2 data-testid="document-name">{invoice.name}</h2>
      <p data-testid="document-status">{invoice.payment_state}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {invoice.lines.map((line) => (
            <tr key={line.id} data-testid="document-line">
              <td>{line.label}</td>
              <td style={{ textAlign: 'right' }}>{line.display_type ? '' : line.quantity}</td>
              <td style={{ textAlign: 'right' }}>
                {line.display_type ? '' : formatMoney(line.price_subtotal, invoice.currency)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>
              <strong>Total</strong>
            </td>
            <td />
            <td style={{ textAlign: 'right' }}>
              <strong data-testid="document-total">
                {formatMoney(invoice.amount_total, invoice.currency)}
              </strong>
            </td>
          </tr>
          <tr>
            <td>Amount due</td>
            <td />
            <td style={{ textAlign: 'right' }}>
              <span data-testid="document-residual">
                {formatMoney(invoice.amount_residual, invoice.currency)}
              </span>
            </td>
          </tr>
        </tfoot>
      </table>
      <p>
        <a href={`/api/v1/portal/invoices/${invoice.id}/pdf`} data-testid="document-pdf">
          Download PDF
        </a>
      </p>
    </section>
  );
}
