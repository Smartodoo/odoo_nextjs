import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';

import { psp } from '@/lib/psp';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

const NO_STORE = { 'Cache-Control': 'private, no-store' };

type CheckoutSummary = {
  order_ref: string;
  currency: string;
  /** Integer minor units, computed by Odoo. Passed to the PSP VERBATIM. */
  amount_total_minor: number;
  steps: { ready_to_pay: boolean };
};

/**
 * The amount authority.
 *
 * The browser posts NOTHING that influences the charge. We read the total from
 * Odoo with the caller's own session cookie (so record rules apply and the
 * total is theirs), create the intent for that amount, and register the
 * transaction in Odoo - which re-reads amount_total a second time.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // Forward the session cookie AND the CSRF token: the transaction endpoint is
  // a normal mutating route behind the double-submit guard, and this request
  // originates from the allowlisted Next origin, so the guard passes normally.
  // It is satisfied, not exempted.
  const jar = await cookies();
  const cookieHeader = jar.getAll().map((c) => `${c.name}=${c.value}`).join('; ');
  const csrf = jar.get('csrf_token')?.value ?? '';
  // Same-origin fetches do send Origin on POST, but fall back to our own
  // origin anyway: Odoo's allowlist check rejects an EMPTY Origin on mutating
  // routes, and this server-to-server hop must present the browser-facing
  // origin the deployment allowlisted (website_api.allowed_origins).
  const origin = request.headers.get('origin') ?? new URL(request.url).origin;

  const summaryResponse = await fetch(`${ODOO_API_BASE}/api/v1/checkout/summary`, {
    headers: { cookie: cookieHeader, origin },
    cache: 'no-store',
  });
  if (!summaryResponse.ok) {
    return NextResponse.json({ error: 'no_cart' }, { status: summaryResponse.status });
  }
  const { data } = (await summaryResponse.json()) as { data: { summary: CheckoutSummary } };
  const summary = data.summary;
  if (!summary.steps.ready_to_pay) {
    return NextResponse.json({ error: 'order_not_ready' }, { status: 422 });
  }

  const intent = await psp().createIntent({
    amountMinor: summary.amount_total_minor,
    currency: summary.currency,
    orderRef: summary.order_ref,
    txReference: summary.order_ref,
  });

  const txResponse = await fetch(`${ODOO_API_BASE}/api/v1/checkout/transaction`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      cookie: cookieHeader,
      origin,
      'X-CSRF-Token': csrf,
    },
    body: JSON.stringify({ provider_reference: intent.providerReference }),
    cache: 'no-store',
  });
  if (!txResponse.ok) {
    return NextResponse.json({ error: 'transaction_failed' }, { status: txResponse.status });
  }

  // providerReference stays server-side.
  return NextResponse.json(
    { clientSecret: intent.clientSecret, orderRef: summary.order_ref, config: psp().publicConfig() },
    { headers: NO_STORE },
  );
}
