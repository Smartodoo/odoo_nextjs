'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

/**
 * The header's session-aware corner: "Sign in" for a visitor, "My account"
 * for a session. The chrome is ISR/static, so this must be a client island —
 * the same reason MiniCart is one. Renders the anonymous link until /me
 * answers, so the static shell and the first client render agree and there is
 * no hydration mismatch; a signed-in visitor sees the label swap right after.
 */
export default function AccountLink({ className }: { className?: string }) {
  const [authenticated, setAuthenticated] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/v1/me', { cache: 'no-store', credentials: 'same-origin' })
      .then((response) => response.json())
      .then((body) => {
        if (!cancelled) setAuthenticated(Boolean(body?.data?.authenticated));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const linkClass = className ?? 'opacity-80 transition hover:opacity-100';
  return authenticated ? (
    <Link href="/account/orders" prefetch={false} className={linkClass} data-testid="nav-account">
      My account
    </Link>
  ) : (
    <Link href="/login" prefetch={false} className={linkClass} data-testid="nav-login">
      Sign in
    </Link>
  );
}
