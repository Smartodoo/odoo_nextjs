import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { OdooApiError } from '@/lib/odoo';
import { formatEventRange } from '@/lib/date';
import { getEvent, idFromSlug } from '@/lib/content';
import Prose from '@/components/blocks/Prose';
import EventSeatsIsland from '@/components/EventSeatsIsland';
import RegisterIsland from '@/components/RegisterIsland';

export const revalidate = 3600;
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const id = idFromSlug(slug);
  if (!id) return {};
  try {
    const event = await getEvent(slug, id);
    return { title: event.name, description: event.subtitle };
  } catch {
    return {};
  }
}

export default async function EventPage({ params }: Props) {
  const { slug } = await params;
  const id = idFromSlug(slug);
  if (!id) notFound();
  let event;
  try {
    event = await getEvent(slug, id);
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-12 sm:px-6">
      <p className="kicker">
        {formatEventRange(event.date_begin, event.date_end, event.date_tz)}
      </p>
      <h1 className="mt-4 text-4xl font-medium tracking-tight sm:text-5xl" style={{ color: 'var(--o-cc1-headings)' }} data-testid="event-title">
        {event.name}
      </h1>
      {event.subtitle && <p className="mt-3 text-lg opacity-70">{event.subtitle}</p>}
      {(event.address || event.organizer) && (
        <p className="mt-4 text-sm opacity-60">
          {event.address}{event.organizer ? ` · Organised by ${event.organizer}` : ''}
        </p>
      )}
      {/* Seats are LIVE data — island only, never in this ISR shell. */}
      <EventSeatsIsland slug={slug} />
      {event.description && <Prose html={event.description} className="mt-10" />}
      <section className="mt-12 border-t border-hairline pt-8">
        <h2 className="text-xl font-medium">Tickets</h2>
        <RegisterIsland eventId={event.id} slug={slug} tickets={event.tickets}
          isMultiSlots={event.is_multi_slots} slots={event.slots ?? []} />
      </section>
    </main>
  );
}
