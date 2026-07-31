import { NextResponse, type NextRequest } from 'next/server';

import type { RedirectRow } from '@/app/api/redirects/route';

/**
 * Serves the editor-managed 301s from Odoo.
 *
 * WHY THE TWO-STEP (proxy -> /api/redirects -> Odoo) INSTEAD OF FETCHING ODOO
 * HERE: Next 16 states plainly that "using fetch with options.cache,
 * options.next.revalidate, or options.next.tags has no effect in Proxy". Proxy
 * runs outside the app's caching runtime, so nothing fetched here is ever in the
 * Data Cache and revalidateTag('redirects') - which Odoo already fires
 * post-commit on every slug change - could never reach it. A map hydrated here
 * once and memoised for the process lifetime would therefore be frozen at boot:
 * the first slug rename after a deploy would go live in Odoo and never redirect
 * a single visitor. That is not a test artifact; it is the whole feature failing
 * silently, which is exactly how SEO regressions happen.
 *
 * So the tag-cached read lives in a Route Handler (app/api/redirects), which IS
 * ordinary server code, and this file only memoises the result briefly.
 *
 * THE REMAINING STALENESS IS REAL AND DELIBERATE. This memo is time-based, not
 * tag-based, because no push channel into Proxy exists - Next explicitly warns
 * against relying on shared modules or globals here, since Proxy may run on a
 * different instance (or a CDN) from the code that would do the pushing. So the
 * honest guarantee is: a slug change is live within TTL_MS, not instantly. Ten
 * seconds of a stale redirect map is invisible to users and to crawlers, and it
 * buys a hot path that costs nothing. The alternative - fetching per request -
 * would put an HTTP round-trip in front of every page view to make a redirect
 * table that changes a few times a month arrive a few seconds sooner.
 */
const TTL_MS = Number(process.env.REDIRECT_CACHE_TTL_MS ?? 10_000);

// Behind Nginx, request.nextUrl.origin is the PUBLIC origin, so the refetch
// would leave the box and come back. Set this to skip that hop.
const INTERNAL_BASE_URL = process.env.INTERNAL_BASE_URL;

let cache: { map: Map<string, RedirectRow>; expiresAt: number } | null = null;
let inFlight: Promise<Map<string, RedirectRow>> | null = null;

async function redirectMap(origin: string): Promise<Map<string, RedirectRow>> {
  if (cache && cache.expiresAt > Date.now()) return cache.map;
  // Single-flight: a burst of traffic on an expired entry must not turn into a
  // burst of refetches.
  if (inFlight) return inFlight;

  inFlight = (async () => {
    let map = cache?.map ?? new Map<string, RedirectRow>();
    try {
      // No cache options here on purpose: they are documented no-ops in Proxy.
      const response = await fetch(`${INTERNAL_BASE_URL ?? origin}/api/redirects`);
      const body = (await response.json()) as { items: RedirectRow[] };
      map = new Map(body.items.map((row) => [row.from, row]));
    } catch {
      // Keep whatever we last knew and try again after the TTL: never block
      // traffic because the ERP (or our own handler) is briefly unreachable.
    }
    cache = { map, expiresAt: Date.now() + TTL_MS };
    inFlight = null;
    return map;
  })();

  return inFlight;
}

export async function proxy(request: NextRequest) {
  const match = (await redirectMap(request.nextUrl.origin)).get(request.nextUrl.pathname);
  if (!match) return NextResponse.next();
  const url = request.nextUrl.clone();
  url.pathname = match.to;
  return NextResponse.redirect(url, match.code === '302' ? 302 : 301);
}

export const config = {
  // Never intercept API, Next internals, or static files. /api is excluded both
  // because those paths are not redirectable content and because this file
  // fetches /api/redirects - matching it would be a loop.
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};
