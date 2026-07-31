import { NextResponse } from 'next/server';

import { settle } from '@/lib/odooSettle';
import { psp } from '@/lib/psp';

// No cookie, no CSRF, no session. Authenticated solely by the PSP signature.
export const dynamic = 'force-dynamic';

export async function POST(request: Request): Promise<NextResponse> {
  // MUST be the raw text. Parsing to JSON and re-serialising would reorder keys
  // and change whitespace, and the signature covers the exact bytes.
  const rawBody = await request.text();
  const signature =
    request.headers.get('stripe-signature') ?? request.headers.get('psp-signature') ?? '';

  const event = psp().parseWebhook(rawBody, signature);
  if (!event) {
    // 400, and nothing else happens. A forged event must not reach Odoo.
    return NextResponse.json({ error: 'bad_signature' }, { status: 400 });
  }

  const result = await settle(event);
  if (!result.ok) {
    // Non-200 on purpose: the PSP retries, which is our only recovery path
    // until Slice 5 lands the durable reconciliation outbox. Returning 200 here
    // would silently drop a captured payment.
    //
    // Caveat: a 422 amount_mismatch has already CLAIMED the event_id in Odoo's
    // psp_event store, so the PSP's retry of the same event returns 200 with
    // settled:false — the retry loop self-terminates. Harmless-but-useless
    // retries are the price of never acking a mismatched capture; the mismatch
    // itself is Slice 5 reconciliation material.
    return NextResponse.json({ error: 'settle_failed' }, { status: 502 });
  }
  return NextResponse.json({ received: true });
}
