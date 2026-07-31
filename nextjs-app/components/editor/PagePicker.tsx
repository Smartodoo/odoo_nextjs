'use client';

import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';

import { useHydrated } from '@/lib/useHydrated';

/**
 * "Open a page by slug".
 *
 * There is deliberately no pages-listing endpoint (spec: the backoffice list
 * view already exists in Odoo), so this navigates by slug instead of browsing.
 * The slug is only used to build a path — authorization and existence are
 * decided by the draft endpoint the editor then calls.
 */
export default function PagePicker() {
  const router = useRouter();
  const ready = useHydrated();
  const [slug, setSlug] = useState('home');

  function open(event: FormEvent) {
    event.preventDefault();
    const trimmed = slug.trim().replace(/^\/+/, '');
    if (trimmed) router.push(`/editor/${trimmed}`);
  }

  return (
    <form onSubmit={open} className="mt-6 flex gap-2" data-testid="editor-picker">
      <label className="sr-only" htmlFor="editor-slug">
        Page slug
      </label>
      <input
        id="editor-slug"
        value={slug}
        onChange={(event) => setSlug(event.target.value)}
        placeholder="home"
        data-testid="editor-slug"
        className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900"
      />
      <button
        type="submit"
        disabled={!ready}
        data-testid="editor-open"
        className="shrink-0 rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
      >
        Open
      </button>
    </form>
  );
}
