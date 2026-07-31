'use client';

/**
 * The one browser-side client for the Odoo REST API.
 *
 * Extracted from lib/cart.ts (which re-exports it, so existing imports keep
 * working) because every island now needs the same three properties:
 *
 *  - `no-store` + `same-origin`: these calls carry the session cookie and
 *    return per-customer data, so a shared cache entry would serve one
 *    shopper's state to another.
 *  - the CSRF double-submit: Odoo seeds a `csrf_token` cookie on any safe GET
 *    and expects it echoed in a header, which a cross-site form cannot do.
 *  - the envelope: `{data}` on success, `{error:{message}}` on failure.
 */

export function csrfToken(): string {
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : '';
}

/** Ensure the double-submit cookie exists before the first mutation. */
export async function primeCsrf(): Promise<void> {
  if (!csrfToken()) await fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' });
}

/**
 * A failed API call, carrying the parts callers actually branch on.
 *
 * `status` matters: 401 means "sign in", 403 means "not allowed", 422 means
 * "your input" — three different pieces of UI. Throwing a bare Error forced
 * islands to pre-flight /api/v1/me just to tell them apart, which is an extra
 * round-trip to recover information the response already had.
 */
export class ApiCallError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiCallError';
    this.status = status;
    this.code = code;
  }
}

export async function apiCall<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Built through Headers, not object spread: spreading a `Headers` instance
  // yields {} and spreading a [k,v][] yields {0:…,1:…}, either of which drops
  // the caller's headers silently. Caller-supplied entries are applied last
  // so they still win over the defaults.
  const headers = new Headers({ 'X-CSRF-Token': csrfToken() });
  // A multipart body carries its own Content-Type INCLUDING the boundary the
  // browser generated, and only the browser knows it. Setting the header here
  // — even to multipart/form-data — replaces that value with a boundary-less
  // one, and the server then parses zero parts: the media upload would answer
  // "multipart 'file' is required" for every file. Auto-detected rather than
  // exposed as a flag so no call site can forget it.
  if (!(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));

  const response = await fetch(path, {
    ...init,
    cache: 'no-store',
    credentials: 'same-origin',
    headers,
  });
  // Tolerate a non-JSON body: an Nginx 502 or a gateway timeout answers HTML,
  // and a bare response.json() would surface that as an opaque SyntaxError
  // instead of the status the caller needs.
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiCallError(
      response.status,
      body?.error?.code ?? 'request_failed',
      body?.error?.message ?? `Request failed (${response.status})`,
    );
  }
  return body?.data as T;
}
