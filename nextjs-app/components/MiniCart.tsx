'use client';

import Link from 'next/link';

import { useCart } from '@/components/CartProvider';

export default function MiniCart() {
  const { cart } = useCart();
  return (
    <Link href="/cart" className="text-sm" data-testid="mini-cart">
      Cart (<span data-testid="mini-cart-count">{cart.cart_quantity}</span>)
    </Link>
  );
}
