import { cookies } from 'next/headers';

const ODOO_API_BASE = process.env.ODOO_API_BASE ?? 'http://127.0.0.1:8069';

export type Envelope<T> = {
  data: T;
  meta: { request_id: string | null };
};

export type ApiErrorBody = {
  error: { code: string; message: string; details: Record<string, unknown> };
};

export class OdooApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

type FetchOptions = {
  /** ISR cache tags. Omit for per-user data, which must never be cached. */
  tags?: string[];
  /** Time-based fallback in seconds; the safety net if a webhook is lost. */
  revalidate?: number;
  /** Forward the caller's Odoo session so record rules apply to the real user. */
  forwardSession?: boolean;
};

/**
 * Server-side fetch against the Odoo REST API.
 *
 * Anonymous, cacheable reads leave forwardSession off. Anything per-user MUST
 * set forwardSession and stay uncached, or one user's data lands in a shared
 * cache entry.
 */
export async function odooFetch<T>(path: string, options: FetchOptions = {}): Promise<T> {
  const { tags, revalidate, forwardSession = false } = options;

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (forwardSession) {
    const sessionId = (await cookies()).get('session_id')?.value;
    if (sessionId) headers.Cookie = `session_id=${sessionId}`;
  }

  const response = await fetch(`${ODOO_API_BASE}${path}`, {
    headers,
    ...(forwardSession
      ? { cache: 'no-store' as const }
      : { next: { tags, revalidate } }),
  });

  const body = await response.json();

  if (!response.ok) {
    const { error } = body as ApiErrorBody;
    throw new OdooApiError(response.status, error?.code ?? 'unknown', error?.message ?? 'Request failed');
  }

  return (body as Envelope<T>).data;
}
