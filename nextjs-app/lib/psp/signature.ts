import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Stripe's webhook signature scheme, implemented directly.
 *
 * Header shape: `t=<unix seconds>,v1=<hex hmac sha256>` where the signed
 * payload is `${timestamp}.${rawBody}`. This is Stripe's documented format, so
 * a real Stripe webhook verifies against this code unchanged.
 *
 * Why not the `stripe` npm package: taking the dependency buys us
 * `constructEvent` and nothing else we need, while the fake driver has to
 * produce signatures the same verifier accepts. Owning ~30 lines here means the
 * offline test suite exercises the SAME verifier that runs in production,
 * rather than a stub that could drift from it.
 */

const TOLERANCE_SECONDS = 300;

/**
 * HMAC-SHA256 over `${timestamp}.${body}`, hex-encoded.
 *
 * Exported because it is the ONE place this computation lives: signPayload and
 * verifySignature wrap it in Stripe's header format, and lib/odooSettle.ts
 * sends the same digest in separate X-WebsiteApi-* headers (matching Odoo's
 * utils/hmac_guard.py). Sharing it keeps the settle call on the tested path.
 */
export function hmacHex(body: string, secret: string, timestamp: number): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function signPayload(body: string, secret: string, timestamp: number): string {
  return `t=${timestamp},v1=${hmacHex(body, secret, timestamp)}`;
}

export function verifySignature(
  body: string,
  header: string,
  secret: string,
  now: number = Math.floor(Date.now() / 1000),
): boolean {
  const parts = new Map(
    (header ?? '')
      .split(',')
      .map((part) => part.split('=', 2))
      .filter((pair): pair is [string, string] => pair.length === 2),
  );

  const timestamp = Number(parts.get('t'));
  const provided = parts.get('v1');
  if (!Number.isInteger(timestamp) || !provided) return false;
  if (Math.abs(now - timestamp) > TOLERANCE_SECONDS) return false;

  const expected = hmacHex(body, secret, timestamp);

  // Both are fixed-length hex, so a length check before timingSafeEqual cannot
  // leak anything the caller does not already control.
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
