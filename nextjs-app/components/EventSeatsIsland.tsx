'use client';

import { useEffect, useState } from 'react';

type Availability = {
  event: { seats_limited: boolean; seats_available: number };
};

/** Live seats: fetched client-side, no-store — never baked into ISR. */
export default function EventSeatsIsland({ slug }: { slug: string }) {
  const [availability, setAvailability] = useState<Availability | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/events/${encodeURIComponent(slug)}/availability`,
      { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        if (!cancelled && body) setAvailability(body.data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [slug]);
  if (!availability?.event.seats_limited) return null;
  return (
    <p className="mt-4 inline-block rounded-full bg-surface px-3 py-1 text-sm"
       style={{ color: 'var(--foreground)' }}
       data-testid="event-seats">
      {availability.event.seats_available} seats left
    </p>
  );
}
