'use client';

import { useState } from 'react';

import { useHydrated } from '@/lib/useHydrated';

import { useCart } from '@/components/CartProvider';
import { addLine } from '@/lib/cart';

export default function AddToCartIsland({ productId }: { productId: number }) {
  const { apply } = useCart();
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');

  // The server-rendered button is visible before React hydrates, and a click in
  // that window is silently lost — no handler, no POST, nothing. Shipping it
  // disabled and enabling on mount closes the gap for real users on slow
  // devices, and lets Playwright's actionability wait (click waits for
  // enabled) synchronise on hydration instead of racing it.
  const ready = useHydrated();

  async function submit() {
    setBusy(true);
    setWarning('');
    try {
      // Odoo's response is the new truth, including any quantity it capped.
      const next = await addLine(productId, quantity);
      apply(next);
      if (next.warning) setWarning(next.warning);
    } catch (error) {
      setWarning(error instanceof Error ? error.message : 'Could not add to cart');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-3" data-testid="add-to-cart">
      <input
        type="number"
        min={1}
        value={quantity}
        onChange={(event) => setQuantity(Math.max(1, Number(event.target.value) || 1))}
        className="w-16 rounded border px-2 py-1"
        aria-label="Quantity"
        data-testid="add-qty"
      />
      <button
        type="button"
        onClick={submit}
        disabled={!ready || busy}
        className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
        data-testid="add-button"
      >
        {busy ? 'Adding…' : 'Add to cart'}
      </button>
      {warning ? <p className="text-sm text-amber-700" data-testid="cart-warning">{warning}</p> : null}
    </div>
  );
}
