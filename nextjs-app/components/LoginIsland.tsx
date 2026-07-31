'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useHydrated } from '@/lib/useHydrated';

import { useCart } from '@/components/CartProvider';
import { csrfToken, primeCsrf, type Cart } from '@/lib/cart';

/**
 * Credentials go straight from the browser to Odoo. Nothing is proxied through
 * a server component, nothing is stored, and the response body carries the
 * merged cart so the header count is right the moment the page changes.
 */
type LoginResult = { mfa_required?: boolean; cart?: Cart };

export default function LoginIsland() {
  const router = useRouter();
  const { apply, refresh } = useCart();
  const [step, setStep] = useState<'credentials' | 'mfa'>('credentials');
  // Same dead-click window as AddToCartIsland: the server-rendered submit is
  // visible before hydration, and a click there is lost. Disabled until mount.
  const ready = useHydrated();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function post(path: string, payload: Record<string, unknown>): Promise<LoginResult> {
    await primeCsrf();
    const response = await fetch(path, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken() },
      body: JSON.stringify(payload),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body?.error?.message ?? 'Sign-in failed');
    return body.data as LoginResult;
  }

  async function submitCredentials(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const data = await post('/api/v1/auth/login', {
        login: form.get('login'), password: form.get('password'),
      });
      // A partial session deliberately carries no cart and no user: the caller
      // has proved one factor only, so there is nothing to apply yet.
      if (data.mfa_required) { setStep('mfa'); return; }
      if (data.cart) apply(data.cart);
      router.push('/cart');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Sign-in failed');
    } finally {
      setBusy(false);
    }
  }

  async function submitTotp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    const form = new FormData(event.currentTarget);
    try {
      const data = await post('/api/v1/auth/mfa', { totp_token: form.get('totp_token') });
      if (data.cart) apply(data.cart);
      await refresh();
      router.push('/cart');
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Invalid code');
    } finally {
      setBusy(false);
    }
  }

  if (step === 'mfa') {
    return (
      <form onSubmit={submitTotp} className="space-y-3" data-testid="mfa-form">
        <label className="block">
          Authentication code
          <input name="totp_token" inputMode="numeric" autoComplete="one-time-code"
                 className="mt-1 w-full rounded border px-3 py-2" data-testid="totp-input" />
        </label>
        <button type="submit" disabled={!ready || busy}
                className="rounded bg-black px-4 py-2 text-white" data-testid="totp-submit">
          Verify
        </button>
        {error ? <p className="text-red-700" data-testid="login-error">{error}</p> : null}
      </form>
    );
  }

  return (
    <form onSubmit={submitCredentials} className="space-y-3" data-testid="login-form">
      <label className="block">
        Email or username
        {/*
          NOT type="email". res.users.login is a free-form string — "admin" is a
          valid Odoo login — and type="email" makes constraint validation fail
          the form, so onSubmit never fires and the user gets a browser tooltip
          instead of Odoo's answer. That silently locks every non-email account
          out of the storefront.
        */}
        <input name="login" type="text" autoComplete="username"
               className="mt-1 w-full rounded border px-3 py-2" data-testid="login-input" />
      </label>
      <label className="block">
        Password
        <input name="password" type="password" autoComplete="current-password"
               className="mt-1 w-full rounded border px-3 py-2" data-testid="password-input" />
      </label>
      <button type="submit" disabled={!ready || busy}
              className="rounded bg-black px-4 py-2 text-white" data-testid="login-submit">
        Sign in
      </button>
      {error ? <p className="text-red-700" data-testid="login-error">{error}</p> : null}
    </form>
  );
}
