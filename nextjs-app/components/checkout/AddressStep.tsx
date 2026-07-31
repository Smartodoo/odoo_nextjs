'use client';

import { useState } from 'react';

import { setAddress, type CheckoutSummary as Summary } from '@/lib/checkout';

/**
 * PUT /api/v1/checkout/address. Odoo re-resolves taxes from the address, so the
 * summary that comes back may reprice every line — `onApply` replaces the whole
 * summary and the totals panel simply re-renders the new numbers.
 *
 * KNOWN GAP: `country_id` / `state_id` are raw Odoo ids because the API surface
 * ships no countries endpoint in this slice — there is nothing to populate a
 * <select> from without hardcoding per-database ids, which is worse. The
 * labelled numeric inputs keep the form honest and testable until a
 * /api/v1/checkout/countries endpoint exists.
 */
export default function AddressStep({
  summary, onApply,
}: {
  summary: Summary;
  onApply: (next: Summary) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const address = summary.address;

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (field: string) => String(form.get(field) ?? '').trim();

    const countryId = Number.parseInt(text('country_id'), 10);
    if (!Number.isInteger(countryId) || countryId <= 0) {
      setError('Country id must be a positive number');
      return;
    }
    const stateRaw = text('state_id');
    const stateId = stateRaw ? Number.parseInt(stateRaw, 10) : undefined;
    if (stateRaw && (!Number.isInteger(stateId) || (stateId as number) <= 0)) {
      setError('State id must be a positive number');
      return;
    }

    setBusy(true);
    setError('');
    try {
      onApply(await setAddress({
        name: text('name'),
        street: text('street'),
        street2: text('street2') || undefined,
        city: text('city'),
        zip: text('zip'),
        country_id: countryId,
        state_id: stateId,
        phone: text('phone') || undefined,
      }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save the address');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" data-testid="address-form">
      <label className="block">
        Full name
        <input name="name" type="text" required autoComplete="shipping name"
               defaultValue={address?.name ?? summary.contact.name}
               className="mt-1 w-full rounded border px-3 py-2" data-testid="address-name" />
      </label>
      <label className="block">
        Street
        <input name="street" type="text" required autoComplete="shipping address-line1"
               defaultValue={address?.street ?? ''}
               className="mt-1 w-full rounded border px-3 py-2" data-testid="address-street" />
      </label>
      <label className="block">
        Street 2 <span className="text-sm text-gray-500">(optional)</span>
        <input name="street2" type="text" autoComplete="shipping address-line2"
               defaultValue={address?.street2 ?? ''}
               className="mt-1 w-full rounded border px-3 py-2" data-testid="address-street2" />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          City
          <input name="city" type="text" required autoComplete="shipping address-level2"
                 defaultValue={address?.city ?? ''}
                 className="mt-1 w-full rounded border px-3 py-2" data-testid="address-city" />
        </label>
        <label className="block">
          ZIP
          <input name="zip" type="text" required autoComplete="shipping postal-code"
                 defaultValue={address?.zip ?? ''}
                 className="mt-1 w-full rounded border px-3 py-2" data-testid="address-zip" />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          Country id
          <input name="country_id" type="number" required min={1} step={1} inputMode="numeric"
                 defaultValue={address?.country_id ?? ''}
                 className="mt-1 w-full rounded border px-3 py-2" data-testid="address-country" />
        </label>
        <label className="block">
          State id <span className="text-sm text-gray-500">(optional)</span>
          <input name="state_id" type="number" min={1} step={1} inputMode="numeric"
                 className="mt-1 w-full rounded border px-3 py-2" data-testid="address-state" />
        </label>
      </div>
      <label className="block">
        Phone <span className="text-sm text-gray-500">(optional)</span>
        <input name="phone" type="tel" autoComplete="shipping tel"
               defaultValue={address?.phone ?? ''}
               className="mt-1 w-full rounded border px-3 py-2" data-testid="address-phone" />
      </label>
      <button type="submit" disabled={busy}
              className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
              data-testid="address-submit">
        Save address
      </button>
      {error ? <p className="text-red-700" data-testid="address-error">{error}</p> : null}
    </form>
  );
}
