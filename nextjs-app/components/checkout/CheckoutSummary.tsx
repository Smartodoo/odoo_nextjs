'use client';

import type { CheckoutSummary as Summary } from '@/lib/checkout';

/**
 * The totals panel. Every figure below is a field Odoo computed — no
 * `qty * price`, no `subtotal + tax`, and the numbers are printed unformatted
 * so the e2e oracle can compare the rendered text to /api/v1/checkout/summary
 * verbatim (a `toFixed(2)` here would be an invisible divergence from the
 * source of truth). This mirrors CartContents exactly.
 */
export default function CheckoutSummaryPanel({ summary }: { summary: Summary }) {
  const productLines = summary.lines.filter((line) => !line.is_delivery);

  return (
    <aside className="h-fit rounded-2xl border border-hairline p-5" data-testid="checkout-summary">
      <h2 className="mb-3 font-semibold">Order {summary.order_ref}</h2>
      <ul className="space-y-2">
        {productLines.map((line) => (
          <li key={line.id} className="flex justify-between gap-3 text-sm" data-testid="summary-line">
            <span className="flex-1" data-testid="summary-line-name">
              {line.name} × <span data-testid="summary-line-qty">{line.qty}</span>
            </span>
            <span data-testid="summary-line-subtotal">{line.price_subtotal}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-4 space-y-1 border-t border-hairline pt-3">
        <div className="flex justify-between">
          <dt>Subtotal</dt>
          <dd data-testid="checkout-subtotal">{summary.amount_untaxed}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Delivery</dt>
          <dd data-testid="checkout-delivery">{summary.amount_delivery}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Tax</dt>
          <dd data-testid="checkout-tax">{summary.amount_tax}</dd>
        </div>
        <div className="flex justify-between font-semibold">
          <dt>Total</dt>
          <dd>
            <span data-testid="checkout-total">{summary.amount_total}</span> {summary.currency}
          </dd>
        </div>
      </dl>
    </aside>
  );
}
