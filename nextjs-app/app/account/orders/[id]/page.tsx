import { notFound, redirect } from 'next/navigation';

import { formatMoney } from '../../../../lib/money';
import { OdooApiError } from '../../../../lib/odoo';
import { fetchOrder } from '../../../../lib/portal';

// params is async in Next 16.
export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  let order;
  try {
    order = await fetchOrder(Number(id));
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 401) {
      redirect(`/login?next=/account/orders/${id}`);
    }
    // Odoo already answers 404 for "not yours" and "does not exist" alike.
    // Passing that straight through keeps the frontend from inventing a
    // distinction the API deliberately refuses to make.
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  return (
    <section data-testid="order-detail">
      <h2 data-testid="document-name">{order.name}</h2>
      <p data-testid="document-status">{order.state}</p>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {order.lines.map((line) => (
            <tr key={line.id} data-testid="document-line">
              <td>{line.label}</td>
              {/* display_type is falsy on a real line and a string on a
                  section/note heading, which carries no quantity or price. */}
              <td style={{ textAlign: 'right' }}>{line.display_type ? '' : line.quantity}</td>
              <td style={{ textAlign: 'right' }}>
                {line.display_type ? '' : formatMoney(line.price_subtotal, order.currency)}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>Untaxed</td>
            <td />
            <td style={{ textAlign: 'right' }}>
              {formatMoney(order.amount_untaxed, order.currency)}
            </td>
          </tr>
          <tr>
            <td>Tax</td>
            <td />
            <td style={{ textAlign: 'right' }}>
              {formatMoney(order.amount_tax, order.currency)}
            </td>
          </tr>
          <tr>
            <td>
              <strong>Total</strong>
            </td>
            <td />
            <td style={{ textAlign: 'right' }}>
              <strong data-testid="document-total">
                {formatMoney(order.amount_total, order.currency)}
              </strong>
            </td>
          </tr>
        </tfoot>
      </table>
      <p>
        <a href={`/api/v1/portal/orders/${order.id}/pdf`} data-testid="document-pdf">
          Download PDF
        </a>
      </p>
    </section>
  );
}
