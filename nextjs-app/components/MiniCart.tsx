'use client';

import Link from 'next/link';

import { useCart } from '@/components/CartProvider';

export default function MiniCart() {
  const { cart } = useCart();
  return (
    // prefetch={false} for the same reason as the rest of the header chrome:
    // this link sits in the viewport of every page, so it would prefetch on
    // every page view.
    <Link href="/cart" prefetch={false} className="text-sm" data-testid="mini-cart">
      Cart (<span data-testid="mini-cart-count">{cart.cart_quantity}</span>)
    </Link>
  );
}
