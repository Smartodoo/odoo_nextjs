'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { useCart } from '@/components/CartProvider';
import { getQuote, removeLine, setLineQuantity, type Quote } from '@/lib/cart';

/**
 * Lines and totals, rendered straight from Odoo's numbers.
 *
 * Note what is absent: no `qty * price_unit`, no `subtotal + tax`. Every figure
 * below is a field Odoo computed. That is the locked "Odoo is the pricing
 * oracle" decision expressed as code — a grep for arithmetic in this file
 * should come back empty.
 *
 * The amounts are also printed unformatted: the e2e oracle assertion compares
 * the rendered text to `/api/v1/quote` verbatim, so a `toFixed(2)` here would
 * be an invisible divergence from the source of truth.
 */
export default function CartContents() {
  const { cart, apply } = useCart();
  const [quote, setQuote] = useState<Quote | null>(null);

  // The deps are cart facts rather than anything the body reads: the quote is a
  // second projection of the same order, so it must be refetched whenever the
  // cart Odoo handed back changes — including a pricelist tier crossing that
  // moves the total without changing the line count.
  useEffect(() => {
    getQuote().then(setQuote).catch(() => setQuote(null));
  }, [cart.id, cart.cart_quantity, cart.amount_total]);

  if (!cart.lines.length) {
    return <p data-testid="cart-empty">Your cart is empty.</p>;
  }

  return (
    <div data-testid="cart-contents">
      <ul>
        {cart.lines.map((line) => (
          <li key={line.id} className="flex items-center gap-4 border-b border-hairline py-4" data-testid="cart-line">
            <span className="flex-1" data-testid="cart-line-name">{line.name}</span>
            <input
              type="number"
              min={0}
              value={line.qty}
              onChange={async (event) => {
                apply(await setLineQuantity(line.id, Number(event.target.value)));
              }}
              className="input-theme w-16 px-2 py-1 text-center"
              aria-label={`Quantity for ${line.name}`}
              data-testid="cart-line-qty"
            />
            <span data-testid="cart-line-subtotal">{line.price_subtotal}</span>
            <button
              type="button"
              onClick={async () => apply(await removeLine(line.id))}
              className="link-editorial text-sm opacity-70 hover:opacity-100"
              data-testid="cart-line-remove"
            >
              Remove
            </button>
          </li>
        ))}
      </ul>

      <dl className="mt-6 space-y-1.5 border-t border-hairline pt-4" data-testid="cart-totals">
        <div className="flex justify-between">
          <dt>Subtotal</dt><dd data-testid="cart-subtotal">{cart.amount_untaxed}</dd>
        </div>
        {quote?.tax_groups.map((group) => (
          <div className="flex justify-between" key={group.name}>
            <dt>{group.name}</dt><dd>{group.amount}</dd>
          </div>
        ))}
        <div className="flex justify-between font-semibold">
          <dt>Total</dt><dd data-testid="cart-total">{cart.amount_total}</dd>
        </div>
      </dl>

      {/*
        prefetch={false}: /checkout is force-dynamic, so a prefetch is a wasted
        per-view RSC request that never produces a cacheable payload — and the
        older specs that still wait on networkidle must not gain a pending
        request on this page.
      */}
      <Link
        href="/checkout"
        prefetch={false}
        className="btn-theme-primary mt-6 inline-block px-4 py-2"
        data-testid="checkout-cta"
      >
        Proceed to checkout
      </Link>
    </div>
  );
}
