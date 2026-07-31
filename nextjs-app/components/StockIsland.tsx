'use client';

import { useEffect, useState } from 'react';

/** Live stock. Never cached: it changes constantly and is not per-page content. */
export default function StockIsland({ productId }: { productId: number }) {
  const [inStock, setInStock] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/catalog/products/${productId}/availability`, { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (!cancelled && body) setInStock(body.data.in_stock); })
      .catch(() => { /* stay silent rather than claim a stock state we don't know */ });
    return () => { cancelled = true; };
  }, [productId]);

  if (inStock === null) return null;
  return (
    <p data-testid="stock" className={inStock ? 'text-green-700' : 'text-red-700'}>
      {inStock ? 'In stock' : 'Out of stock'}
    </p>
  );
}
