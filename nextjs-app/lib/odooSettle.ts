import type { PspEvent } from './psp';
import { hmacHex } from './psp/signature';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

const STATUS_BY_EVENT: Record<PspEvent['type'], 'succeeded' | 'failed' | 'canceled'> = {
  'payment_intent.succeeded': 'succeeded',
  'payment_intent.payment_failed': 'failed',
  'payment_intent.canceled': 'canceled',
};

/**
 * Call Odoo's settle endpoint server-to-server.
 *
 * A SECOND, independent secret: Stripe's signing secret proves the event came
 * from the PSP, this one proves the settle call came from our own tier. One
 * compromised secret must not be enough to confirm an order.
 *
 * The signed payload is `${timestamp}.${body}`, matching utils/hmac_guard.py —
 * the digest comes from the same hmacHex the webhook verifier is built on, so
 * the offline signature tests cover this call too.
 */
export async function settle(event: PspEvent): Promise<{ ok: boolean; status: number }> {
  const secret = process.env.PSP_SHARED_SECRET;
  // Fail CLOSED: an unset secret must never degrade into an unsigned call.
  if (!secret) throw new Error('PSP_SHARED_SECRET is required');

  const body = JSON.stringify({
    event_id: event.id,
    provider_reference: event.providerReference,
    status: STATUS_BY_EVENT[event.type],
    // Passed through verbatim. Odoo converts minor -> major with its own
    // currency helper; doing it here would be money arithmetic in TypeScript.
    captured_amount_minor: event.capturedAmountMinor,
    captured_currency: event.capturedCurrency,
  });

  const timestamp = Math.floor(Date.now() / 1000);

  const response = await fetch(`${ODOO_API_BASE}/api/v1/internal/psp/settle`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-WebsiteApi-Timestamp': String(timestamp),
      'X-WebsiteApi-Signature': hmacHex(body, secret, timestamp),
    },
    body,
    cache: 'no-store',
  });

  return { ok: response.ok, status: response.status };
}
