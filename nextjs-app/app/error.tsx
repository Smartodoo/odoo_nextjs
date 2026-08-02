'use client';

/**
 * The residual outage page. The revalidate receiver refuses to purge while
 * Odoo is down, so a visitor only lands here in the narrow window where a
 * render genuinely cannot complete (e.g. an uncached page during an ERP
 * incident). Auto-retries: outages end, and a visitor who left the tab open
 * should not have to know to refresh.
 */
import { useEffect } from 'react';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  useEffect(() => {
    const timer = setTimeout(reset, 15_000);
    return () => clearTimeout(timer);
  }, [reset]);

  return (
    <main className="mx-auto flex min-h-[50vh] w-full max-w-xl flex-col items-center justify-center px-4 py-16 text-center" data-testid="outage-page">
      <h1 className="text-2xl font-semibold">We&rsquo;ll be right back</h1>
      <p className="mt-3 text-sm opacity-70">
        The store is having a brief moment. This page retries by itself —
        or you can try now.
      </p>
      <button type="button" onClick={reset}
        className="btn-theme-primary mt-6 px-5 py-2 text-sm" data-testid="outage-retry">
        Try again
      </button>
    </main>
  );
}
