import { draftMode } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';

/** Ends a preview session. Deleting the bypass cookie needs no authorization —
 *  the worst outcome is seeing the public page again. */
export async function GET(request: NextRequest) {
  (await draftMode()).disable();
  return NextResponse.redirect(new URL('/', request.url));
}
