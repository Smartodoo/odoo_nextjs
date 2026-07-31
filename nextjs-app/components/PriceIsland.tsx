'use client';

import { useEffect, useState } from 'react';

import { formatMoney } from '@/lib/money';

type Offer = {
  price: number;
  list_price: number;
  has_discounted_price: boolean;
  currency: string;
};

/**
 * Per-customer price. A client island on purpose: the pricelist depends on WHO
 * is asking, so this must never be baked into the shared ISR payload. The
 * anonymous list price is rendered server-side as the initial value.
 *
 * The offer carries its OWN currency code rather than reusing the catalogue
 * one: /offer is pricelist-aware and a pricelist may convert, so relabelling
 * a converted amount with the anonymous code would misstate the price.
 */
export default function PriceIsland({
  productId,
  fallback,
  fallbackCurrency,
}: {
  productId: number;
  fallback: number;
  fallbackCurrency: string;
}) {
  const [offer, setOffer] = useState<Offer | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/catalog/products/${productId}/offer`, { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (!cancelled && body) setOffer(body.data); })
      .catch(() => { /* keep the anonymous price on failure */ });
    return () => { cancelled = true; };
  }, [productId]);

  const price = offer?.price ?? fallback;
  const currency = offer?.currency ?? fallbackCurrency;
  return (
    <p className="text-2xl font-semibold" data-testid="price">
      {formatMoney(price, currency)}
      {offer?.has_discounted_price ? (
        <span className="ml-2 text-base text-gray-500 line-through">
          {formatMoney(offer.list_price, offer.currency)}
        </span>
      ) : null}
    </p>
  );
}
