import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';

import { log } from '@/lib/log';

/**
 * Receives cache tags from the outbox cron's POST.
 *
 * Authenticated by a shared secret, not a session cookie, so it is deliberately
 * outside the CSRF/session guard: it is a server-to-server call.
 *
 * REVALIDATE_SECRET_PREV exists for rotation only: set the new value in Odoo
 * and here, move the old one to _PREV, and drop _PREV once the overlap window
 * closes. Without it a rotation has an ordering problem — whichever side
 * updates first, the other rejects every purge until both have moved, and the
 * outbox burns retry attempts against a healthy endpoint. The runbook's
 * rotation procedure depends on this code path existing.
 */
export async function POST(request: Request) {
  const presented = request.headers.get('X-Revalidate-Secret');
  const accepted = [process.env.REVALIDATE_SECRET, process.env.REVALIDATE_SECRET_PREV]
    .filter(Boolean);
  if (!accepted.length || !presented || !accepted.includes(presented)) {
    log('warn', request, 'revalidate rejected: bad or missing secret');
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  // REFUSE to purge what cannot be rebuilt. revalidateTag with expire: 0
  // DELETES the entry (deliberate - an unpublish must bite immediately), so a
  // purge landing while Odoo is down would destroy the last good copy and the
  // page 500s until Odoo returns - measured, not theoretical: kill Odoo, purge
  // page:home, and every request answers Next's error page. Answering 503 here
  // instead hands the purge back to the outbox, whose retry cap redelivers it
  // once Odoo is reachable. The stale page keeps serving meanwhile, which is
  // exactly what a visitor should see during an ERP incident.
  try {
    const health = await fetch(`${process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069'}/web/health`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    if (!health.ok) throw new Error(`health ${health.status}`);
  } catch {
    log('warn', request, 'revalidate deferred: odoo unreachable, keeping the stale copy');
    return NextResponse.json({ error: 'odoo_unreachable' }, { status: 503 });
  }

  const { tags } = (await request.json()) as { tags?: string[] };
  if (!Array.isArray(tags) || tags.length === 0) {
    log('warn', request, 'revalidate rejected: no tags supplied');
    return NextResponse.json({ error: 'no tags supplied' }, { status: 400 });
  }

  // Next.js 16 requires a second cache-profile argument on revalidateTag, and
  // the profile decides how long the OLD entry may still be served while a fresh
  // one builds in the background. Every named profile is stale-while-revalidate
  // -- the recommended 'max' expires in a year -- so the first visitor after an
  // Odoo edit would still be handed the pre-edit page. That is fine for a blog;
  // it is wrong here, where the ERP is the source of truth and an unpublish has
  // to bite immediately.
  //
  // `{ expire: 0 }` is the documented object form and gives the pre-16
  // single-argument behaviour: hard purge, next request blocks on a fresh fetch.
  // `updateTag` would also work but throws outside a Server Action, and this is
  // a Route Handler.
  for (const tag of tags) revalidateTag(tag, { expire: 0 });
  log('info', request, 'revalidated', { tags });

  return NextResponse.json({ revalidated: tags });
}
