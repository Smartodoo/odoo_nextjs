'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { createIntent, getSummary, type CheckoutSummary as Summary } from '@/lib/checkout';

// When PSP_DRIVER=stripe, load Stripe.js from js.stripe.com and mount the
// Payment Element - hosted fields, so the PAN never touches our origin
// (PCI SAQ-A). When the driver is `fake`, render a plain "Pay now" button that
// posts to /api/psp/fake-confirm. Both paths go through the same
// /api/psp/create-intent call, so the amount authority is identical.

/* ------------------------------------------------------------------ */
/* Stripe branch. Loaded at runtime from Stripe's CDN (no npm package, */
/* per the locked no-new-dependencies decision) and NOT e2e-testable   */
/* on this machine — keep it simple and obviously correct.             */
/* ------------------------------------------------------------------ */

type StripeElementsLike = {
  create(type: 'payment'): { mount(node: HTMLElement): void };
};
type StripeLike = {
  elements(options: { clientSecret: string }): StripeElementsLike;
  confirmPayment(options: {
    elements: StripeElementsLike;
    confirmParams: { return_url: string };
  }): Promise<{ error?: { message?: string } }>;
};

declare global {
  interface Window { Stripe?: (publishableKey: string) => StripeLike }
}

let stripeJsLoader: Promise<void> | null = null;

function loadStripeJs(): Promise<void> {
  if (!stripeJsLoader) {
    stripeJsLoader = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://js.stripe.com/v3/';
      script.onload = () => resolve();
      script.onerror = () => {
        stripeJsLoader = null; // allow a retry after a transient CDN failure
        reject(new Error('Stripe.js failed to load'));
      };
      document.head.appendChild(script);
    });
  }
  return stripeJsLoader;
}

type StripeSession = { clientSecret: string; orderRef: string; publishableKey: string };

export default function PaymentStep({
  summary, onApply,
}: {
  summary: Summary;
  onApply: (next: Summary) => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [stripeSession, setStripeSession] = useState<StripeSession | null>(null);
  const stripeRef = useRef<StripeLike | null>(null);
  const elementsRef = useRef<StripeElementsLike | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);

  // Mount the hosted Payment Element once the intent exists and the container
  // is rendered.
  useEffect(() => {
    if (!stripeSession) return;
    let cancelled = false;
    (async () => {
      try {
        await loadStripeJs();
        if (cancelled || !window.Stripe || !mountRef.current) return;
        const stripe = window.Stripe(stripeSession.publishableKey);
        const elements = stripe.elements({ clientSecret: stripeSession.clientSecret });
        elements.create('payment').mount(mountRef.current);
        stripeRef.current = stripe;
        elementsRef.current = elements;
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'Could not load the payment form');
        }
      }
    })();
    return () => { cancelled = true; };
  }, [stripeSession]);

  async function payNow() {
    setBusy(true);
    setError('');
    try {
      // Re-read the summary first: the intent is about to be created for the
      // LIVE total, so the numbers on screen — and the minor-units figure the
      // fake confirm relays — must be the same fresh server response.
      const fresh = await getSummary();
      onApply(fresh);
      if (!fresh.steps.ready_to_pay) return; // apply() moved the flow back to the open step

      const intent = await createIntent();

      if (intent.config.publishableKey) {
        // Stripe branch: render the hosted fields; the customer confirms there
        // and Stripe redirects to return_url. Truth still comes from the
        // webhook + poller, never from that redirect.
        setStripeSession({
          clientSecret: intent.clientSecret,
          orderRef: intent.orderRef,
          publishableKey: intent.config.publishableKey,
        });
        return;
      }

      // FAKE DRIVER ONLY. The provider reference is never exposed to the
      // browser, but the fake driver's clientSecret embeds the intent id as
      // `${id}_secret_${orderRef}` (lib/psp/fake.ts), so we recover it here to
      // stand in for "the customer completed payment at the PSP". The Stripe
      // branch never parses a clientSecret.
      const providerReference = intent.clientSecret.split('_secret_')[0];
      const confirm = await fetch('/api/psp/fake-confirm', {
        method: 'POST',
        cache: 'no-store',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        // No amount. A real PSP captures what the INTENT authorized, and the
        // browser has no say in it; passing one here would hand a client-side
        // number a route to the ledger even though Odoo would later refuse it.
        body: JSON.stringify({ providerReference }),
      });
      if (!confirm.ok) throw new Error('The payment could not be confirmed');
      router.push(`/checkout/confirmation?ref=${encodeURIComponent(intent.orderRef)}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Payment failed');
    } finally {
      setBusy(false);
    }
  }

  async function confirmStripe() {
    const stripe = stripeRef.current;
    const elements = elementsRef.current;
    if (!stripe || !elements || !stripeSession) return;
    setBusy(true);
    setError('');
    // On success Stripe navigates to return_url, so this only resolves with a
    // validation/decline error to show.
    const { error: stripeError } = await stripe.confirmPayment({
      elements,
      confirmParams: {
        return_url: `${window.location.origin}/checkout/confirmation?ref=${encodeURIComponent(stripeSession.orderRef)}`,
      },
    });
    if (stripeError) setError(stripeError.message ?? 'Payment failed');
    setBusy(false);
  }

  if (stripeSession) {
    return (
      <div className="space-y-3" data-testid="payment-stripe">
        <div ref={mountRef} data-testid="payment-element" />
        <button type="button" disabled={busy} onClick={() => void confirmStripe()}
                className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
                data-testid="payment-confirm">
          Confirm payment
        </button>
        {error ? <p className="text-red-700" data-testid="payment-error">{error}</p> : null}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <button type="button" disabled={busy} onClick={() => void payNow()}
              className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
              data-testid="pay-now">
        {busy ? 'Processing…' : <>Pay {summary.amount_total} {summary.currency}</>}
      </button>
      {error ? <p className="text-red-700" data-testid="payment-error">{error}</p> : null}
    </div>
  );
}
