/**
 * Display formatting for the datetime strings Odoo ships.
 *
 * Odoo serialises datetimes as naive UTC ('YYYY-MM-DD HH:MM:SS', sometimes
 * with microseconds). These helpers parse that shape explicitly — handing the
 * raw string to `new Date()` would read it as LOCAL time and shift every
 * timestamp by the server's offset.
 *
 * The locale is pinned ('en-GB') for the same reason formatMoney pins one:
 * these run in server components, and letting the box's locale leak in would
 * make prerendered pages differ between machines.
 */

function parseOdooUtc(value: string): Date | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/);
  if (!match) return null;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi, s));
}

/** '2026-06-30T15:27:04.956172' -> '30 Jun 2026'. Falls back to the input. */
export function formatDate(value: string | null): string {
  if (!value) return '—';
  const parsed = parseOdooUtc(value);
  if (!parsed) return value;
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(parsed);
}

/**
 * An event's span, rendered in the EVENT's timezone — the one piece of tz
 * context Odoo attaches to the record ('date_tz'). A same-day event collapses
 * to one date with a time range, matching how Odoo's own event page reads.
 */
export function formatEventRange(begin: string, end: string, timeZone: string): string {
  const from = parseOdooUtc(begin);
  const to = parseOdooUtc(end);
  if (!from || !to) return `${begin} → ${end}`;
  const day = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone,
  });
  const time = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit', minute: '2-digit', timeZone,
  });
  if (day.format(from) === day.format(to)) {
    return `${day.format(from)}, ${time.format(from)} – ${time.format(to)}`;
  }
  return `${day.format(from)}, ${time.format(from)} → ${day.format(to)}, ${time.format(to)}`;
}
