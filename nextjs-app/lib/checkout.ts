'use client';

/**
 * Browser-side checkout client. Mirrors lib/cart.ts: everything is `no-store`
 * and same-origin (the checkout is per-customer), mutations echo the CSRF
 * double-submit cookie in a header, and every mutation resolves to the fresh
 * `CheckoutSummary` Odoo computed — which REPLACES local state.
 *
 * There is deliberately NO money arithmetic in this module or its consumers.
 * Odoo computes every amount (including the minor-units figure the PSP needs);
 * we render and relay what it returns.
 */

import { csrfToken, primeCsrf } from './cart';

export interface CheckoutSummary {
  order_id: number;
  order_ref: string;
  state: string;
  currency: string;
  amount_untaxed: number;
  amount_tax: number;
  amount_delivery: number;
  amount_total: number;
  amount_total_minor: number;
  lines: Array<{
    id: number; name: string; qty: number;
    price_unit: number; price_subtotal: number; price_total: number; is_delivery: boolean;
  }>;
  contact: { set: boolean; email: string; name: string };
  address: null | {
    name: string; street: string; street2: string; city: string;
    zip: string; state: string; country: string; country_id: number | null; phone: string;
  };
  carrier: null | { id: number; name: string };
  require_payment: boolean;
  steps: { contact: boolean; address: boolean; delivery: boolean; ready_to_pay: boolean };
}

export interface DeliveryMethod {
  carrier_id: number; name: string; price: number;
  undiscounted_price: number; free_applied: boolean; currency: string; warning: string;
}

export interface OrderState {
  ref: string; state: string; is_confirmed: boolean;
  amount_total: number; currency: string; amount_paid: number; is_paid: boolean;
}

export interface AddressInput {
  name: string;
  street: string;
  street2?: string;
  city: string;
  zip: string;
  country_id: number;
  state_id?: number;
  phone?: string;
}

/** Response of POST /api/psp/create-intent (a Next route — no {data} envelope). */
export interface CreatedPayment {
  clientSecret: string;
  orderRef: string;
  config: { driver?: string; publishableKey?: string };
}

/** Carries the Odoo error code so steps can branch (409 account_exists, 422 …). */
export class CheckoutError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'CheckoutError';
  }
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
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new CheckoutError(
      response.status,
      body?.error?.code ?? 'request_failed',
      body?.error?.message ?? 'Request failed',
    );
  }
  return (body as { data: T }).data;
}

/**
 * Who is this session? Doubles as the CSRF primer: /api/v1/me is the same safe
 * GET primeCsrf() uses to seed the double-submit cookie.
 */
export async function getAuthenticated(): Promise<boolean> {
  const me = await call<{ authenticated: boolean }>('/api/v1/me', { method: 'GET' });
  return me.authenticated;
}

export async function getSummary(): Promise<CheckoutSummary> {
  return (await call<{ summary: CheckoutSummary }>('/api/v1/checkout/summary', {
    method: 'GET',
  })).summary;
}

/** Guest: {email, name?}. Logged-in: {} — the session decides, the body is ignored. */
export async function setContact(body: { email?: string; name?: string }): Promise<CheckoutSummary> {
  await primeCsrf();
  return (await call<{ summary: CheckoutSummary }>('/api/v1/checkout/contact', {
    method: 'POST',
    body: JSON.stringify(body),
  })).summary;
}

export async function setAddress(body: AddressInput): Promise<CheckoutSummary> {
  await primeCsrf();
  return (await call<{ summary: CheckoutSummary }>('/api/v1/checkout/address', {
    method: 'PUT',
    body: JSON.stringify(body),
  })).summary;
}

export async function getDeliveryMethods(): Promise<DeliveryMethod[]> {
  return (await call<{ methods: DeliveryMethod[] }>('/api/v1/checkout/delivery-methods', {
    method: 'GET',
  })).methods;
}

export async function setDelivery(carrierId: number): Promise<CheckoutSummary> {
  await primeCsrf();
  return (await call<{ summary: CheckoutSummary }>('/api/v1/checkout/delivery', {
    method: 'POST',
    body: JSON.stringify({ carrier_id: carrierId }),
  })).summary;
}

/**
 * Ask our own Next route to create the payment intent. The browser sends NO
 * amount — the route re-reads the total from Odoo with this session's cookie
 * and registers the transaction there. The response is not enveloped.
 */
export async function createIntent(): Promise<CreatedPayment> {
  // The route forwards this session's csrf_token cookie to Odoo's transaction
  // endpoint, so the cookie must exist before we call.
  await primeCsrf();
  const response = await fetch('/api/psp/create-intent', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new CheckoutError(
      response.status,
      typeof body?.error === 'string' ? body.error : 'payment_failed',
      'Could not start the payment',
    );
  }
  return body as CreatedPayment;
}

export async function getOrderState(ref: string): Promise<OrderState> {
  return (await call<{ order: OrderState }>(
    `/api/v1/checkout/order/${encodeURIComponent(ref)}`,
    { method: 'GET' },
  )).order;
}
