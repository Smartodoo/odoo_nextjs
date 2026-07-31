import { NextResponse } from 'next/server';

import { fakeAuthorization } from '@/lib/psp/fake';
import { signPayload } from '@/lib/psp/signature';

/**
 * Stands in for "the customer completed payment at the PSP".
 *
 * Only reachable when PSP_DRIVER is not `stripe`. It emits a properly signed
 * webhook to our own /api/psp/webhook, so the e2e flow exercises the real
 * signature verification, the real settle HMAC and the real Odoo confirm path -
 * everything except the card form and the network hop to Stripe.
 *
 * The captured amount defaults to what the INTENT was authorized for, because
 * that is the only thing a real PSP can capture. `amountMinor`/`currency`
 * remain accepted as an explicit override so a test can play the part of a
 * client lying about the capture - which Odoo's _validate_amount must refuse.
 */
export async function POST(request: Request): Promise<NextResponse> {
  if (process.env.PSP_DRIVER === 'stripe') {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  const { providerReference, amountMinor, currency, outcome } = await request.json();
  const authorized = fakeAuthorization(providerReference);
  const body = JSON.stringify({
    id: `evt_fake_${Date.now()}_${providerReference}`,
    type:
      outcome === 'fail' ? 'payment_intent.payment_failed' : 'payment_intent.succeeded',
    providerReference,
    capturedAmountMinor: amountMinor ?? authorized?.amountMinor,
    capturedCurrency: currency ?? authorized?.currency,
  });

  const secret = process.env.PSP_WEBHOOK_SECRET ?? 'whsec_fake';
  const signature = signPayload(body, secret, Math.floor(Date.now() / 1000));

  const origin = new URL(request.url).origin;
  const response = await fetch(`${origin}/api/psp/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'psp-signature': signature },
    body,
    cache: 'no-store',
  });

  return NextResponse.json({ delivered: response.ok }, { status: response.ok ? 200 : 502 });
}
