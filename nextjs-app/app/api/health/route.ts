import { NextResponse } from 'next/server';

/**
 * Next.js liveness for the Nginx upstream check.
 *
 * It deliberately does NOT call Odoo. A liveness probe exists to tell "this
 * process is dead" apart from "its dependency is dead"; one that fails when
 * Odoo is down makes Nginx pull healthy Next instances out of the pool during
 * an Odoo incident, converting a degraded site into an offline one.
 *
 * The gap this leaves — both up, but unable to talk to each other — is real
 * and is not detectable here. It needs synthetic end-to-end monitoring, which
 * is recorded as a post-1.0 item in the slice-5 spec (§10).
 */
export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(
    {
      status: 'ok',
      commit: process.env.GIT_COMMIT ?? 'unknown',
      ts: new Date().toISOString(),
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
