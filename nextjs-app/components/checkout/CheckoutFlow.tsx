'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';

import {
  CheckoutError,
  getAuthenticated,
  getSummary,
  type CheckoutSummary as Summary,
} from '@/lib/checkout';

import AddressStep from './AddressStep';
import CheckoutSummaryPanel from './CheckoutSummary';
import ContactStep from './ContactStep';
import DeliveryStep from './DeliveryStep';
import PaymentStep from './PaymentStep';

export type StepId = 'contact' | 'address' | 'delivery' | 'payment';

/**
 * Owns the authoritative summary. Same contract as CartProvider: every step
 * mutation resolves to the summary Odoo computed, and `apply` REPLACES local
 * state with it — totals are never optimistic, and the active step is
 * re-derived from the server's own `steps` flags rather than from what the
 * user just clicked.
 */
function firstOpenStep(summary: Summary): StepId {
  if (!summary.steps.contact) return 'contact';
  if (!summary.steps.address) return 'address';
  if (!summary.steps.delivery) return 'delivery';
  return 'payment';
}

function StepSection({
  index, title, done, active, doneLabel, onEdit, testId, children,
}: {
  index: number;
  title: string;
  done: boolean;
  active: boolean;
  doneLabel: string;
  onEdit?: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-t border-hairline pt-5 pb-1" data-testid={testId}>
      <div className="flex items-center justify-between">
        <h2 className="kicker mb-3">
          {index}. {title}
        </h2>
        {done && !active && onEdit ? (
          <button type="button" onClick={onEdit} className="text-sm underline"
                  data-testid={`${testId}-edit`}>
            Change
          </button>
        ) : null}
      </div>
      {done && !active ? (
        <p className="mt-1 text-sm text-gray-600" data-testid={`${testId}-done`}>{doneLabel}</p>
      ) : null}
      {active ? <div className="mt-3">{children}</div> : null}
    </section>
  );
}

export default function CheckoutFlow() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [active, setActive] = useState<StepId>('contact');
  const [status, setStatus] = useState<'loading' | 'ready' | 'empty' | 'error'>('loading');

  const apply = useCallback((next: Summary) => {
    setSummary(next);
    setActive(firstOpenStep(next));
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // getAuthenticated is a safe GET on /api/v1/me, so it also seeds the
        // CSRF cookie before the first mutation.
        const [auth, initial] = await Promise.all([getAuthenticated(), getSummary()]);
        if (cancelled) return;
        setAuthenticated(auth);
        setSummary(initial);
        setActive(firstOpenStep(initial));
        setStatus('ready');
      } catch (caught) {
        if (cancelled) return;
        setStatus(caught instanceof CheckoutError && caught.code === 'no_cart' ? 'empty' : 'error');
      }
    })();
    return () => { cancelled = true; };
  }, []);

  if (status === 'loading') {
    return <p data-testid="checkout-loading">Loading your checkout…</p>;
  }
  if (status === 'empty' || !summary) {
    return (
      <p data-testid="checkout-empty">
        Your cart is empty. <Link href="/shop" className="underline">Continue shopping</Link>
      </p>
    );
  }
  if (status === 'error') {
    return <p data-testid="checkout-error">The checkout could not be loaded. Please try again.</p>;
  }

  const address = summary.address;
  const addressLabel = address
    ? [address.name, address.street, address.city, address.country].filter(Boolean).join(', ')
    : '';

  return (
    <div className="grid gap-8 md:grid-cols-[1fr_20rem]" data-testid="checkout-flow">
      <div className="space-y-4">
        <StepSection index={1} title="Contact" testId="step-contact"
                     done={summary.steps.contact} active={active === 'contact'}
                     doneLabel={summary.contact.email || summary.contact.name}
                     onEdit={() => setActive('contact')}>
          <ContactStep summary={summary} authenticated={authenticated} onApply={apply} />
        </StepSection>

        <StepSection index={2} title="Delivery address" testId="step-address"
                     done={summary.steps.address} active={active === 'address'}
                     doneLabel={addressLabel}
                     onEdit={() => setActive('address')}>
          <AddressStep summary={summary} onApply={apply} />
        </StepSection>

        <StepSection index={3} title="Delivery method" testId="step-delivery"
                     done={summary.steps.delivery} active={active === 'delivery'}
                     doneLabel={summary.carrier?.name ?? 'No delivery needed'}
                     onEdit={() => setActive('delivery')}>
          <DeliveryStep summary={summary} onApply={apply} />
        </StepSection>

        <StepSection index={4} title="Payment" testId="step-payment"
                     done={false} active={active === 'payment'}
                     doneLabel="">
          <PaymentStep summary={summary} onApply={apply} />
        </StepSection>
      </div>

      <CheckoutSummaryPanel summary={summary} />
    </div>
  );
}
