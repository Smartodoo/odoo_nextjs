'use client';

import { createContext, useCallback, useContext, useEffect, useState } from 'react';

import { EMPTY_CART, getCart, type Cart } from '@/lib/cart';

/**
 * Holds the authoritative cart.
 *
 * "Authoritative" is the whole contract: islands may show an optimistic count
 * while a request is in flight, but every response REPLACES local state. If
 * Odoo caps a quantity for stock, crosses a pricelist tier, or merges lines,
 * the UI corrects itself rather than arguing.
 */
type CartContextValue = {
  cart: Cart;
  pending: boolean;
  apply: (next: Cart) => void;
  refresh: () => Promise<void>;
};

const CartContext = createContext<CartContextValue | null>(null);

export function useCart(): CartContextValue {
  const value = useContext(CartContext);
  if (!value) throw new Error('useCart must be used inside CartProvider');
  return value;
}

export default function CartProvider({ children }: { children: React.ReactNode }) {
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [pending, setPending] = useState(false);

  const refresh = useCallback(async () => {
    setPending(true);
    try {
      setCart(await getCart());
    } catch {
      /* leave the last known cart on a transient failure */
    } finally {
      setPending(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  return (
    <CartContext.Provider value={{ cart, pending, apply: setCart, refresh }}>
      {children}
    </CartContext.Provider>
  );
}
