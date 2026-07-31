'use client';

import Link from 'next/link';
import { useState } from 'react';

import { CheckoutError, setContact, type CheckoutSummary as Summary } from '@/lib/checkout';

/**
 * Guest: email (+ optional name) → POST {email, name}. Logged-in: a single
 * confirm that POSTs {} — the session decides who the customer is and the
 * server ignores any body, so there is nothing to type.
 *
 * A 409 account_exists is not an error to retry: the email belongs to a
 * registered user, and letting a guest attach a cart to it would be an account
 * takeover. We say so and point at /login.
 */
export default function ContactStep({
  summary, authenticated, onApply,
}: {
  summary: Summary;
  authenticated: boolean;
  onApply: (next: Summary) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [accountExists, setAccountExists] = useState(false);

  async function run(body: { email?: string; name?: string }) {
    setBusy(true);
    setError('');
    setAccountExists(false);
    try {
      onApply(await setContact(body));
    } catch (caught) {
      if (caught instanceof CheckoutError && caught.code === 'account_exists') {
        setAccountExists(true);
      } else {
        setError(caught instanceof Error ? caught.message : 'Could not save your contact details');
      }
    } finally {
      setBusy(false);
    }
  }

  if (authenticated) {
    const who = summary.contact.email || summary.contact.name || 'your account';
    return (
      <div className="space-y-3">
        <button type="button" disabled={busy} onClick={() => run({})}
                className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
                data-testid="contact-continue">
          Continue as {who}
        </button>
        {error ? <p className="text-red-700" data-testid="contact-error">{error}</p> : null}
      </div>
    );
  }

  return (
    <form
      className="space-y-3"
      data-testid="contact-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const email = String(form.get('email') ?? '').trim();
        const name = String(form.get('name') ?? '').trim();
        void run(name ? { email, name } : { email });
      }}
    >
      <label className="block">
        Email
        {/* Genuinely an email (unlike the login identifier), so type="email" is correct. */}
        <input name="email" type="email" required autoComplete="email"
               defaultValue={summary.contact.email}
               className="mt-1 w-full rounded border px-3 py-2" data-testid="contact-email" />
      </label>
      <label className="block">
        Name <span className="text-sm text-gray-500">(optional)</span>
        <input name="name" type="text" autoComplete="name"
               defaultValue={summary.contact.name}
               className="mt-1 w-full rounded border px-3 py-2" data-testid="contact-name" />
      </label>
      <button type="submit" disabled={busy}
              className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
              data-testid="contact-submit">
        Continue
      </button>
      {accountExists ? (
        <p className="text-amber-700" data-testid="contact-account-exists">
          This email already has an account.{' '}
          <Link href="/login" className="underline">Sign in</Link> to continue.
        </p>
      ) : null}
      {error ? <p className="text-red-700" data-testid="contact-error">{error}</p> : null}
    </form>
  );
}
