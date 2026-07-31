'use client';

import { useEffect, useState } from 'react';

type Offer = { price: number; list_price: number; has_discounted_price: boolean };

/**
 * Per-customer price. A client island on purpose: the pricelist depends on WHO
 * is asking, so this must never be baked into the shared ISR payload. The
 * anonymous list price is rendered server-side as the initial value.
 */
export default function PriceIsland({ productId, fallback }: { productId: number; fallback: number }) {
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
  return (
    <p className="text-2xl font-semibold" data-testid="price">
      {price.toFixed(2)}
      {offer?.has_discounted_price ? (
        <span className="ml-2 text-base text-gray-500 line-through">{offer.list_price.toFixed(2)}</span>
      ) : null}
    </p>
  );
}
