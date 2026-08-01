/**
 * One-line JSON logs carrying the Nginx-minted request id.
 *
 * Nginx mints $request_id and sets X-Request-Id on both upstreams, so a single
 * id ties an Nginx access line, a Next.js line and an Odoo line together. The
 * value is echoed, never trusted: it is a correlation hint, not an identity,
 * so it is truncated and stripped of anything that could forge a log line.
 *
 * Twin of `odoo-addon/website_api/utils/logging.py` — same placeholder, same
 * allowed character set, same 64-character cap. Change one, change the other.
 */

const MAX_ID = 64;

export function requestId(request: Request): string {
  const raw = request.headers.get('X-Request-Id') ?? '';
  // Strip everything but alphanumerics and dashes so a caller cannot inject a
  // newline and fabricate a second, plausible-looking log entry.
  const clean = raw.replace(/[^a-zA-Z0-9-]/g, '').slice(0, MAX_ID);
  return clean || '-';
}

type Level = 'info' | 'warn' | 'error';

export function log(
  level: Level,
  request: Request,
  message: string,
  extra: Record<string, unknown> = {},
) {
  const line = JSON.stringify({
    level,
    request_id: requestId(request),
    route: new URL(request.url).pathname,
    message,
    ...extra,
  });
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}
