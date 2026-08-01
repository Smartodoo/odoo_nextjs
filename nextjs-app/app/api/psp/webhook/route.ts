import { NextResponse } from 'next/server';

import { log } from '@/lib/log';
import { settle } from '@/lib/odooSettle';
import { psp } from '@/lib/psp';

// No cookie, no CSRF, no session. Authenticated solely by the PSP signature.
export const dynamic = 'force-dynamic';

// `force-dynamic` governs rendering, NOT the response headers: Next 16 sends
// this route's responses with no Cache-Control at all (measured, not assumed).
// The nginx carve-out adds one in production, but a settle acknowledgement must
// not be cacheable because of what happens to sit in front of it.
const NO_STORE = { 'Cache-Control': 'private, no-store' };

export async function POST(request: Request): Promise<NextResponse> {
  // MUST be the raw text. Parsing to JSON and re-serialising would reorder keys
  // and change whitespace, and the signature covers the exact bytes.
  const rawBody = await request.text();
  const signature =
    request.headers.get('stripe-signature') ?? request.headers.get('psp-signature') ?? '';

  const event = psp().parseWebhook(rawBody, signature);
  if (!event) {
    // 400, and nothing else happens. A forged event must not reach Odoo.
    // The REASON only - never the payload or the signature. A rejected webhook
    // is exactly the case where the body is most likely to be hostile, and a
    // log file is read by more people than the request path is.
    log('warn', request, 'psp webhook rejected: bad signature');
    return NextResponse.json({ error: 'bad_signature' }, { status: 400, headers: NO_STORE });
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
    log('error', request, 'psp webhook settle failed', { event_id: event.id });
    return NextResponse.json({ error: 'settle_failed' }, { status: 502, headers: NO_STORE });
  }
  log('info', request, 'psp webhook settled', { event_id: event.id });
  return NextResponse.json({ received: true }, { headers: NO_STORE });
}
