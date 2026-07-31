import Link from 'next/link';
import type { Metadata } from 'next';
import { listEvents } from '@/lib/content';

export const revalidate = 3600;
export const metadata: Metadata = { title: 'Events' };

function formatDate(value: string | null) {
  if (!value) return '';
  return new Date(value.replace(' ', 'T') + 'Z').toLocaleDateString('en', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}

/** One date for a same-day event, a range otherwise. */
function formatRange(begin: string, end: string) {
  const from = formatDate(begin);
  const to = formatDate(end);
  return !to || from === to ? from : `${from} – ${to}`;
}

export default async function EventsIndex() {
  const { items } = await listEvents();
  // The API pages by id so its keyset cursor stays correct (controllers/
  // events.py) and leaves display order to us; a page of 24 sorts here.
  const events = [...items].sort((a, b) => a.date_begin.localeCompare(b.date_begin));
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <header className="mb-10 border-b border-neutral-200 pb-6 dark:border-neutral-800">
        <h1 className="text-3xl font-semibold tracking-tight">Events</h1>
      </header>
      {events.length === 0 ? (
        <p className="py-24 text-center text-neutral-500">No upcoming events.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="event-grid">
          {events.map((event) => (
            <li key={event.id} className="group">
              <Link
                href={`/events/${event.slug}`}
                className="flex h-full flex-col rounded-xl border border-neutral-200 p-6 transition hover:border-neutral-400 dark:border-neutral-800 dark:hover:border-neutral-600"
              >
                <time className="text-xs font-medium uppercase tracking-wide text-neutral-500">
                  {formatRange(event.date_begin, event.date_end)}
                </time>
                <h2 className="mt-2 text-lg font-semibold group-hover:underline group-hover:underline-offset-4">
                  {event.name}
                </h2>
                {event.subtitle && (
                  <p className="mt-2 line-clamp-2 text-sm text-neutral-600 dark:text-neutral-400">
                    {event.subtitle}
                  </p>
                )}
                {/* address_inline already ends with the country name, so the
                    country is a FALLBACK for venue-less events, not a suffix. */}
                {(event.address || event.country) && (
                  <p className="mt-3 text-sm text-neutral-500">
                    {event.address || event.country}
                  </p>
                )}
                {event.tags.length > 0 && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {event.tags.map((tag) => (
                      <span key={tag.id}
                        className="rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
                        {tag.name}
                      </span>
                    ))}
                  </div>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
