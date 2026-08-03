import { notFound, redirect } from 'next/navigation';

import { formatDate } from '../../../../lib/date';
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
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-medium tracking-tight" data-testid="document-name">{order.name}</h2>
          <p className="mt-1 text-sm opacity-70">
            {formatDate(order.date_order ?? null)}
            {' · '}
            <span className="capitalize" data-testid="document-status">{order.state}</span>
          </p>
        </div>
        <a
          href={`/api/v1/portal/orders/${order.id}/pdf`}
          data-testid="document-pdf"
          className="btn-theme-secondary px-4 py-2 text-sm"
        >
          Download PDF
        </a>
      </div>
      <div className="mt-6 overflow-hidden rounded-xl border border-hairline">
        <table className="w-full border-collapse text-sm">
          <tbody>
            {order.lines.map((line) => (
              <tr key={line.id} data-testid="document-line"
                className="border-b border-hairline last:border-b-0">
                {/* display_type is falsy on a real line and a string on a
                    section/note heading, which carries no quantity or price. */}
                <td className={`px-4 py-3 ${line.display_type ? 'text-xs font-medium uppercase tracking-wide opacity-60' : ''}`}>
                  {line.label}
                </td>
                <td className="px-4 py-3 text-right tabular-nums opacity-70">
                  {line.display_type ? '' : line.quantity}
                </td>
                <td className="px-4 py-3 text-right tabular-nums">
                  {line.display_type ? '' : formatMoney(line.price_subtotal, order.currency)}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-hairline">
            <tr>
              <td className="px-4 py-2 pt-4 opacity-70">Untaxed</td>
              <td />
              <td className="px-4 py-2 pt-4 text-right tabular-nums">
                {formatMoney(order.amount_untaxed, order.currency)}
              </td>
            </tr>
            <tr>
              <td className="px-4 py-2 opacity-70">Tax</td>
              <td />
              <td className="px-4 py-2 text-right tabular-nums">
                {formatMoney(order.amount_tax, order.currency)}
              </td>
            </tr>
            <tr>
              <td className="px-4 py-3 font-semibold">Total</td>
              <td />
              <td className="px-4 py-3 text-right font-semibold tabular-nums">
                <span data-testid="document-total">
                  {formatMoney(order.amount_total, order.currency)}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}
