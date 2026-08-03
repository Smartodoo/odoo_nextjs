import { createHmac, timingSafeEqual } from 'crypto';
import { draftMode } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { odooFetch, OdooApiError } from '@/lib/odoo';

/**
 * Preview gate (spec §7). Two independent checks, both required:
 *   1. A signed, expiring token minted by Odoo's editor-only
 *      /preview-token endpoint (HMAC over base64url({slug,uid,exp})).
 *   2. A LIVE editor check: the draft endpoint is called with the
 *      caller's own session cookie — if Odoo answers 401/403/404 the
 *      cookie's user is not (or no longer) an editor, and no draft
 *      cookie is set. Fails closed on an unset PREVIEW_SECRET.
 */

/**
 * The slug is attacker-influenced the moment the secret leaks, and it is also
 * a free-text Char in Odoo, so an editor could store one by hand. It is
 * interpolated into a redirect target, and `new URL('//evil.example', base)`
 * resolves to a DIFFERENT HOST — as does `/\evil.example`, which browsers read
 * as protocol-relative too. A positive charset (no leading '/', no '\', no
 * dots, hence no '..' traversal either) is the only check that closes both.
 */
const SAFE_SLUG = /^[a-z0-9][a-z0-9/-]*$/i;

export async function GET(request: NextRequest) {
  const secret = process.env.PREVIEW_SECRET;
  const token = request.nextUrl.searchParams.get('token') ?? '';
  // No secret configured => no preview. Never fall back to a default.
  if (!secret || !token.includes('.')) {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  const [payload, signature] = token.split('.', 2);
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const given = Buffer.from(signature, 'utf8');
  const wanted = Buffer.from(expected, 'utf8');
  // timingSafeEqual THROWS on a length mismatch, so the length check is not an
  // optimisation — it is what keeps a short signature from 500-ing the route.
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  let claims: { slug?: string; exp?: number };
  try {
    const pad = '='.repeat((4 - (payload.length % 4)) % 4);
    claims = JSON.parse(Buffer.from(payload + pad, 'base64url').toString());
  } catch {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  if (!claims.slug || !claims.exp || claims.exp * 1000 < Date.now()) {
    return NextResponse.json({ error: 'preview token expired' }, { status: 401 });
  }
  if (!SAFE_SLUG.test(claims.slug)) {
    return NextResponse.json({ error: 'invalid preview token' }, { status: 401 });
  }
  try {
    await odooFetch(`/api/v1/pages/${encodeURIComponent(claims.slug)}/draft`, {
      forwardSession: true,
    });
  } catch (error) {
    const status = error instanceof OdooApiError ? error.status : 502;
    return NextResponse.json({ error: 'editor session required' }, { status });
  }
  (await draftMode()).enable();
  const destination = claims.slug === 'home' ? '/' : `/${claims.slug}`;
  // RELATIVE Location on purpose. `new URL(destination, request.url)` bakes
  // in the hostname `next start` was configured with (localhost), so a
  // browser that reached us as 127.0.0.1 — or any proxy alias — was bounced
  // to a DIFFERENT origin, where neither the Odoo session nor the just-set
  // draft cookie exists and the preview silently shows the published page.
  // A relative redirect keeps whatever origin the browser used; SAFE_SLUG
  // above guarantees the value cannot be protocol-relative.
  return new NextResponse(null, { status: 307, headers: { Location: destination } });
}
