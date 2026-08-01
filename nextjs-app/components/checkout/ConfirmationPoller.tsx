'use client';

import { useEffect, useState } from 'react';

import { getOrderState, type OrderState } from '@/lib/checkout';

// Truth comes from Odoo, never from the PSP redirect. `?redirect_status=succeeded`
// in the URL is a UX hint we deliberately ignore: a spoofed redirect must not be
// able to render a success page for an unpaid order.
// Poll /api/v1/checkout/order/<ref> with backoff for ~60s, then show
// "we're still confirming your payment" rather than an error - the webhook may
// simply be slow, and telling a customer who has paid that something failed is
// worse than telling them to wait.

const TOTAL_MS = 60_000;
const INITIAL_DELAY_MS = 1_000;
const MAX_DELAY_MS = 8_000;

type Phase = 'polling' | 'confirmed' | 'timeout';

export default function ConfirmationPoller({ orderRef }: { orderRef: string }) {
  const [phase, setPhase] = useState<Phase>('polling');
  const [order, setOrder] = useState<OrderState | null>(null);
  // Bumped by "Check again" to restart the polling effect from scratch.
  const [round, setRound] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    let delay = INITIAL_DELAY_MS;

    async function tick() {
      try {
        const state = await getOrderState(orderRef);
        if (cancelled) return;
        setOrder(state);
        if (state.is_confirmed) {
          setPhase('confirmed');
          return;
        }
      } catch {
        // A 404 (session ledger not yet seen, or a mistyped ref) and a
        // transient network failure are treated exactly like "not confirmed
        // yet": keep polling, never surface an error.
      }
      if (cancelled) return;
      if (Date.now() - startedAt >= TOTAL_MS) {
        setPhase('timeout');
        return;
      }
      timer = setTimeout(() => void tick(), delay);
      delay = Math.min(delay * 1.5, MAX_DELAY_MS);
    }

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [orderRef, round]);

  if (phase === 'confirmed' && order) {
    return (
      <div data-testid="confirmation-confirmed">
        <h1 className="mb-2 text-2xl font-semibold">Thank you — your order is confirmed</h1>
        <p>
          Order <strong data-testid="confirmation-ref">{order.ref}</strong>
          {' — '}
          <span data-testid="confirmation-total">{order.amount_total}</span> {order.currency}
          {order.is_paid ? <span data-testid="confirmation-paid"> · Paid</span> : null}
        </p>
      </div>
    );
  }

  if (phase === 'timeout') {
    return (
      <div data-testid="confirmation-still-confirming">
        <h1 className="mb-2 text-2xl font-semibold">We&apos;re still confirming your payment</h1>
        <p>
          Order <strong data-testid="confirmation-ref">{orderRef}</strong> — your payment is being
          processed. This can take a moment; you will not be charged twice.
        </p>
        <button
          type="button"
          onClick={() => { setPhase('polling'); setRound((current) => current + 1); }}
          className="btn-theme-secondary mt-3 px-4 py-2"
          data-testid="confirmation-retry"
        >
          Check again
        </button>
      </div>
    );
  }

  return (
    <div data-testid="confirmation-processing">
      <h1 className="mb-2 text-2xl font-semibold">Processing your payment…</h1>
      <p>
        Order <strong data-testid="confirmation-ref">{orderRef}</strong> — hold on while we confirm
        your payment.
      </p>
    </div>
  );
}
