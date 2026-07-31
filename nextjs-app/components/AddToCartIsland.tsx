'use client';

import { useState } from 'react';

import { useCart } from '@/components/CartProvider';
import { addLine } from '@/lib/cart';

export default function AddToCartIsland({ productId }: { productId: number }) {
  const { apply } = useCart();
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [warning, setWarning] = useState('');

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
        disabled={busy}
        className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
        data-testid="add-button"
      >
        {busy ? 'Adding…' : 'Add to cart'}
      </button>
      {warning ? <p className="text-sm text-amber-700" data-testid="cart-warning">{warning}</p> : null}
    </div>
  );
}
