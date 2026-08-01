'use client';

import Link from 'next/link';
import { useState } from 'react';

import { ApiCallError, apiCall, primeCsrf } from '@/lib/api';
import type { EventSlot, EventTicket } from '@/lib/content';
import { useHydrated } from '@/lib/useHydrated';

type Props = {
  eventId: number;
  /** Reserved: the register endpoint keys on the event id, but the slug keeps
   *  the island's contract aligned with every other event component. */
  slug: string;
  tickets: EventTicket[];
  isMultiSlots: boolean;
  /** Open slots from the detail payload; only meaningful when isMultiSlots. */
  slots: EventSlot[];
};

/** Odoo returns 0 for a free ticket and null when event_product is absent. */
const isFree = (ticket: EventTicket) => !ticket.price || ticket.price <= 0;

/**
 * Ticket list + free-ticket registration.
 *
 * Free tickets register straight through /api/v1/events/<id>/register; PAID
 * tickets deliberately do not. Odoo answers them 422 by design because the
 * charge has to go through the sale.order / payment pipeline — money is never
 * computed or collected here.
 */
export default function RegisterIsland({ eventId, tickets, isMultiSlots, slots }: Props) {
  // Pre-hydration clicks are lost, so every button stays disabled until mount —
  // the same gate AddToCartIsland and NewsletterIsland use.
  const ready = useHydrated();
  const [busy, setBusy] = useState(0); // ticket id in flight, 0 = idle
  const [done, setDone] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [signInRequired, setSignInRequired] = useState(false);
  const [slotId, setSlotId] = useState(0);
  // The slot is chosen once for the visit, not per ticket - one session, one
  // time. The buttons stay disabled until it is picked, so the API's
  // slot_required 422 is a server-side backstop rather than the normal path.
  const needsSlot = isMultiSlots && slotId === 0;

  async function register(ticketId: number) {
    setBusy(ticketId);
    setError('');
    setSignInRequired(false);
    try {
      await primeCsrf();
      await apiCall(`/api/v1/events/${eventId}/register`, {
        method: 'POST',
        body: JSON.stringify(
          isMultiSlots ? { ticket_id: ticketId, slot_id: slotId }
                       : { ticket_id: ticketId }),
      });
      setDone((previous) => [...previous, ticketId]);
    } catch (caught) {
      // Branch on the status the response already carried. This used to need a
      // /api/v1/me pre-flight because apiCall threw a bare Error and 401 was
      // indistinguishable from 422 once raised.
      if (caught instanceof ApiCallError && caught.status === 401) {
        setSignInRequired(true);
        return;
      }
      // The enveloped message is Odoo's own (sold out, paid ticket, slot
      // required); showing it verbatim keeps one explanation, not two.
      setError(caught instanceof Error ? caught.message : 'Registration failed');
    } finally {
      setBusy(0);
    }
  }

  if (tickets.length === 0) {
    return <p className="mt-4 text-sm text-neutral-500">No tickets on sale.</p>;
  }

  return (
    <div className="mt-4" data-testid="ticket-list">
      {isMultiSlots && (
        slots.length === 0 ? (
          // Every slot is past or sold out. The detail payload only carries
          // OPEN slots, so an empty list here means nothing is bookable.
          <p className="mb-4 text-sm text-neutral-500" data-testid="register-no-slots">
            No sessions are currently open for registration.
          </p>
        ) : (
          <label className="mb-4 flex flex-wrap items-center gap-3 text-sm">
            <span className="font-medium">Session</span>
            <select
              value={slotId}
              onChange={(changed) => setSlotId(Number(changed.target.value))}
              data-testid="register-slot"
              className="rounded-lg border border-neutral-300 bg-transparent px-3 py-2 dark:border-neutral-700"
            >
              <option value={0}>Choose a session…</option>
              {slots.map((slot) => (
                <option key={slot.id} value={slot.id}>{slot.display_name}</option>
              ))}
            </select>
          </label>
        )
      )}
      <ul className="divide-y divide-neutral-200 dark:divide-neutral-800">
        {tickets.map((ticket) => (
          <li key={ticket.id} className="flex flex-wrap items-center gap-4 py-4" data-testid="ticket-row">
            <div className="min-w-0 flex-1">
              <p className="font-medium">{ticket.name}</p>
              {ticket.description && (
                <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">{ticket.description}</p>
              )}
            </div>
            <p className="text-sm tabular-nums text-neutral-600 dark:text-neutral-400" data-testid="ticket-price">
              {/* Display only — the number is Odoo's, unchanged. */}
              {isFree(ticket) ? 'Free' : ticket.price!.toFixed(2)}
            </p>
            {done.includes(ticket.id) ? (
              <p className="text-sm font-medium" data-testid="register-done">You&rsquo;re registered ✓</p>
            ) : isFree(ticket) ? (
              <button
                type="button"
                onClick={() => register(ticket.id)}
                disabled={!ready || busy !== 0 || needsSlot || (isMultiSlots && slots.length === 0)}
                data-testid="register-button"
                title={needsSlot ? 'Choose a session first' : undefined}
                className="shrink-0 rounded-full bg-neutral-900 px-5 py-2 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white"
              >
                {busy === ticket.id ? 'Registering…' : 'Register'}
              </button>
            ) : (
              <p className="text-sm text-neutral-500" data-testid="register-paid">Via checkout</p>
            )}
          </li>
        ))}
      </ul>
      {signInRequired && (
        <p role="alert" className="mt-4 text-sm" data-testid="register-signin">
          <Link href="/login" prefetch={false} className="underline underline-offset-4">
            Sign in to register
          </Link>
        </p>
      )}
      {error && (
        <p role="alert" data-testid="register-error" className="mt-4 text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
