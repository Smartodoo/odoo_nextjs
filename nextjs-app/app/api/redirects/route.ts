import { NextResponse } from 'next/server';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

export type RedirectRow = { from: string; to: string; code: string };

/**
 * The redirect map, wrapped in a Route Handler so it can be cached by TAG.
 *
 * Proxy (formerly middleware) cannot do this itself: Next 16 documents that
 * `cache`, `next.revalidate` and `next.tags` "have no effect in Proxy", so a
 * fetch made there is never in the Data Cache and revalidateTag can never reach
 * it. A Route Handler is ordinary server code, so the fetch below IS cached and
 * IS purged when Odoo POSTs the 'redirects' tag to /api/revalidate after a slug
 * change. Proxy then reads this endpoint instead of Odoo, which is what keeps
 * the ERP off the hot path.
 *
 * Public on purpose: a 301 map is public information, and it carries no
 * per-user data. /api/ is disallowed in robots.txt.
 */
export async function GET() {
  try {
    const response = await fetch(`${ODOO_API_BASE}/api/v1/seo/redirects`, {
      headers: { Accept: 'application/json' },
      next: { tags: ['redirects'], revalidate: 3600 },
    });
    if (!response.ok) throw new Error(`Odoo returned ${response.status}`);
    const body = await response.json();
    return NextResponse.json({ items: (body.data?.items ?? []) as RedirectRow[] });
  } catch {
    // Never fail closed: an unreachable ERP must not take the storefront with
    // it. Losing redirects degrades SEO; a 500 here would break every page.
    return NextResponse.json({ items: [] as RedirectRow[] });
  }
}
