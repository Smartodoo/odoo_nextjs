'use client';

import { useEffect, useState } from 'react';

import {
  getDeliveryMethods,
  setDelivery,
  type CheckoutSummary as Summary,
  type DeliveryMethod,
} from '@/lib/checkout';

/**
 * Rates come from Odoo's rate_shipment — including the free-over rule, which is
 * why a method can carry BOTH `price` (charged) and `undiscounted_price`: we
 * render "Free (was X)" without computing either number ourselves.
 *
 * Only the active step renders its body, so this component mounts fresh every
 * time the shopper reaches it — the mount-time fetch always rates the current
 * address.
 */
export default function DeliveryStep({
  summary, onApply,
}: {
  summary: Summary;
  onApply: (next: Summary) => void;
}) {
  const [methods, setMethods] = useState<DeliveryMethod[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getDeliveryMethods()
      .then((found) => { if (!cancelled) setMethods(found); })
      .catch((caught) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'Could not load delivery methods');
        }
      });
    return () => { cancelled = true; };
  }, []);

  async function choose(carrierId: number) {
    setBusy(true);
    setError('');
    try {
      onApply(await setDelivery(carrierId));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not set the delivery method');
    } finally {
      setBusy(false);
    }
  }

  if (error && !methods) {
    return <p className="text-red-700" data-testid="delivery-error">{error}</p>;
  }
  if (!methods) {
    return <p data-testid="delivery-loading">Loading delivery methods…</p>;
  }

  return (
    <fieldset className="space-y-2" data-testid="delivery-methods">
      <legend className="sr-only">Delivery method</legend>
      {methods.map((method) => (
        <label key={method.carrier_id}
               className="flex items-center gap-3 rounded border border-hairline px-3 py-2 transition hover:border-current"
               data-testid={`delivery-method-${method.carrier_id}`}>
          <input
            type="radio"
            name="carrier"
            value={method.carrier_id}
            disabled={busy}
            defaultChecked={summary.carrier?.id === method.carrier_id}
            onChange={() => void choose(method.carrier_id)}
          />
          <span className="flex-1">{method.name}</span>
          <span data-testid="delivery-method-price">
            {method.free_applied
              ? <>Free <s>{method.undiscounted_price}</s> {method.currency}</>
              : <>{method.price} {method.currency}</>}
          </span>
          {method.warning ? (
            <span className="text-sm text-amber-700">{method.warning}</span>
          ) : null}
        </label>
      ))}
      {error ? <p className="text-red-700" data-testid="delivery-error">{error}</p> : null}
    </fieldset>
  );
}
