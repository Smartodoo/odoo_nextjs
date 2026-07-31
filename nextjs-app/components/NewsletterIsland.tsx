'use client';

import { useId, useState, type FormEvent } from 'react';

import { apiCall, primeCsrf } from '@/lib/api';
import { useHydrated } from '@/lib/useHydrated';

/**
 * Mutation island: same CSRF double-submit + same-origin + no-store pattern
 * as every other mutation in the app.
 *
 * The success message is deliberately IDENTICAL whether or not the address
 * was already on the list. Odoo answers the same way for both, and saying
 * "already subscribed" here would rebuild the subscriber-enumeration oracle
 * the server endpoint exists to avoid.
 */
export default function NewsletterIsland() {
  // Pre-hydration clicks are lost, so the submit stays disabled until mount.
  const ready = useHydrated();
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<'idle' | 'done' | 'error'>('idle');
  const [email, setEmail] = useState('');
  // A page may legitimately carry TWO newsletter blocks; a hardcoded id would
  // duplicate in the DOM and point both labels at the first input.
  const inputId = useId();

  async function subscribe(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setState('idle');
    try {
      await primeCsrf();
      await apiCall('/api/v1/newsletter/subscribe', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      setState('done');
    } catch {
      setState('error');
    } finally {
      setBusy(false);
    }
  }

  if (state === 'done') {
    return (
      <p className="mt-6 text-sm font-medium" data-testid="newsletter-done">
        Thanks — you are subscribed.
      </p>
    );
  }

  return (
    <div className="mt-8">
      <form onSubmit={subscribe} className="mx-auto flex max-w-md flex-col gap-2 sm:flex-row">
        <label className="sr-only" htmlFor={inputId}>
          Email address
        </label>
        <input
          id={inputId}
          type="email"
          required
          value={email}
          placeholder="you@example.com"
          onChange={(event) => setEmail(event.target.value)}
          data-testid="newsletter-email"
          className="w-full rounded-full border border-neutral-300 px-5 py-2.5 text-sm outline-none transition focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-neutral-100"
        />
        <button
          type="submit"
          disabled={!ready || busy}
          data-testid="newsletter-submit"
          className="shrink-0 rounded-full bg-neutral-900 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white"
        >
          Subscribe
        </button>
      </form>
      {state === 'error' && (
        <p
          role="alert"
          data-testid="newsletter-error"
          className="mt-3 text-sm text-red-700 dark:text-red-400"
        >
          Subscription failed — please try again.
        </p>
      )}
    </div>
  );
}
