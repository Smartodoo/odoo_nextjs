'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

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

  // Monotonic ordering guard. The mount-time refresh snapshots the cart BEFORE
  // any mutation the user fires in the meantime, so on a slow connection its
  // response can arrive AFTER a mutation's apply() and silently rewind the cart
  // (add an item fast enough and the count flips 1 -> 0). Every apply bumps the
  // version; a refresh only commits its response if nothing applied since it
  // started. Mutations always win because their response IS newer truth.
  const version = useRef(0);

  const apply = useCallback((next: Cart) => {
    version.current += 1;
    setCart(next);
  }, []);

  const refresh = useCallback(async () => {
    const started = ++version.current;
    setPending(true);
    try {
      const next = await getCart();
      if (version.current === started) setCart(next);
    } catch {
      /* leave the last known cart on a transient failure */
    } finally {
      setPending(false);
    }
  }, []);

  // Load the cart once on mount. `refresh` is deliberately not CALLED here:
  // it flips `pending` synchronously, and react-hooks/set-state-in-effect
  // rejects a synchronous setState in an effect body — it forces a second
  // render pass before the browser has painted the first. Deferring by a
  // microtask keeps one refresh code path and moves the state change out of
  // the commit; the fetch still starts on the same tick as the first paint.
  useEffect(() => { void Promise.resolve().then(refresh); }, [refresh]);

  return (
    <CartContext.Provider value={{ cart, pending, apply, refresh }}>
      {children}
    </CartContext.Provider>
  );
}
