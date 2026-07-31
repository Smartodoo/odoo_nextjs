'use client';

/**
 * Browser-side cart client.
 *
 * Everything here is `no-store` and same-origin: the cart is per-customer, so a
 * shared cache entry would serve one shopper's lines to another. The CSRF token
 * is the double-submit cookie the Odoo guard seeds on any safe GET — we read it
 * and echo it in a header, which a cross-site form cannot do.
 *
 * There is deliberately NO money arithmetic in this module or its consumers.
 * Odoo computes every amount; we render what it returns.
 */

export type CartLine = {
  id: number;
  product_id: number;
  product_template_id: number;
  name: string;
  qty: number;
  uom_id: number;
  price_unit: number;
  discount: number;
  price_subtotal: number;
  price_tax: number;
  price_total: number;
  no_variant_attribute_value_ids: number[];
  warning: string;
};

export type Cart = {
  id: number | null;
  state: string | null;
  currency: string | null;
  cart_quantity: number;
  lines: CartLine[];
  amount_untaxed: number;
  amount_tax: number;
  amount_total: number;
  warning: string;
};

export type Quote = {
  currency: string | null;
  subtotal: number;
  undiscounted_subtotal: number;
  tax_groups: { name: string; base: number; amount: number }[];
  tax_total: number;
  delivery: null;
  grand_total: number;
};

export const EMPTY_CART: Cart = {
  id: null, state: null, currency: null, cart_quantity: 0, lines: [],
  amount_untaxed: 0, amount_tax: 0, amount_total: 0, warning: '',
};

export function csrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : '';
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken(),
      ...(init.headers ?? {}),
    },
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(body?.error?.message ?? 'Request failed');
  }
  return body.data as T;
}

/** Ensure the double-submit cookie exists before the first mutation. */
export async function primeCsrf(): Promise<void> {
  if (!csrfToken()) await fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' });
}

export async function getCart(): Promise<Cart> {
  return (await call<{ cart: Cart }>('/api/v1/cart', { method: 'GET' })).cart;
}

export async function getQuote(): Promise<Quote> {
  return (await call<{ quote: Quote }>('/api/v1/quote', { method: 'GET' })).quote;
}

export async function addLine(productId: number, quantity: number): Promise<Cart> {
  await primeCsrf();
  return (await call<{ cart: Cart }>('/api/v1/cart/lines', {
    method: 'POST',
    body: JSON.stringify({ product_id: productId, quantity }),
  })).cart;
}

export async function setLineQuantity(lineId: number, quantity: number): Promise<Cart> {
  await primeCsrf();
  return (await call<{ cart: Cart }>(`/api/v1/cart/lines/${lineId}`, {
    method: 'PATCH',
    body: JSON.stringify({ quantity }),
  })).cart;
}

export async function removeLine(lineId: number): Promise<Cart> {
  await primeCsrf();
  return (await call<{ cart: Cart }>(`/api/v1/cart/lines/${lineId}`, {
    method: 'DELETE',
  })).cart;
}
