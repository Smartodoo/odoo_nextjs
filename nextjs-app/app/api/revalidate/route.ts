import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';

/**
 * Receives cache tags from Odoo's post-commit hook.
 *
 * Authenticated by a shared secret, not a session cookie, so it is deliberately
 * outside the CSRF/session guard: it is a server-to-server call.
 */
export async function POST(request: Request) {
  const secret = process.env.REVALIDATE_SECRET;
  if (!secret || request.headers.get('X-Revalidate-Secret') !== secret) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const { tags } = (await request.json()) as { tags?: string[] };
  if (!Array.isArray(tags) || tags.length === 0) {
    return NextResponse.json({ error: 'no tags supplied' }, { status: 400 });
  }

  // Next.js 16 requires a second "profile" argument on revalidateTag; "max"
  // preserves the pre-16 single-arg (immediate, unconditional purge) behavior.
  for (const tag of tags) revalidateTag(tag, 'max');

  return NextResponse.json({ revalidated: tags });
}
