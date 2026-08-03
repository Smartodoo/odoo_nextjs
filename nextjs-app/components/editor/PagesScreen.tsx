'use client';

/**
 * The editor's pages screen (real-CMS increment, spec 2026-08-03): every
 * page of the site — drafts included — plus one-form page creation. The
 * slug is derived from the name as you type but stays editable; Odoo's
 * create endpoint is the authority on slug charset, reserved paths and
 * uniqueness, and its message is surfaced verbatim.
 *
 * Same authorization contract as EditorShell: a 401/403 from the list call
 * renders the denied screen, nothing is re-derived client-side.
 */

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import { createPage, listPages, type PageListItem } from '@/lib/composer';
import { useHydrated } from '@/lib/useHydrated';

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

export default function PagesScreen() {
  const router = useRouter();
  const hydrated = useHydrated();
  const [pages, setPages] = useState<PageListItem[] | null>(null);
  const [denied, setDenied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listPages()
      .then((data) => setPages(data.items))
      .catch((caught: unknown) => {
        if (caught instanceof ApiCallError && (caught.status === 401 || caught.status === 403)) {
          setDenied(true);
          return;
        }
        setError(caught instanceof Error ? caught.message : 'Could not load pages.');
      });
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await primeCsrf();
      const created = await createPage(name.trim(), slug);
      router.push(`/editor/${created.slug}`);
    } catch (caught) {
      if (caught instanceof ApiCallError && (caught.status === 401 || caught.status === 403)) {
        setDenied(true);
        return;
      }
      setError(caught instanceof Error ? caught.message : 'Could not create the page.');
      setBusy(false);
    }
  }

  if (denied) {
    return (
      <main className="mx-auto w-full max-w-lg px-4 py-16" data-testid="editor-denied">
        <h1 className="text-xl font-semibold">Editor access required</h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
          Sign in with an editor account to manage pages.
        </p>
        <Link
          href="/login"
          prefetch={false}
          className="mt-6 inline-block rounded-full bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900"
          data-testid="editor-denied-login"
        >
          Sign in
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto w-full max-w-2xl px-4 py-10" data-testid="pages-screen">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Pages</h1>
        <Link href="/editor/theme" prefetch={false} className="text-sm underline" data-testid="editor-theme-link">
          Theme
        </Link>
      </div>

      <form onSubmit={submit} className="mt-6 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="text-sm font-semibold">New page</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <input
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (!slugTouched) setSlug(slugify(event.target.value));
            }}
            placeholder="Page name"
            aria-label="Page name"
            data-testid="new-page-name"
            className="rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900"
          />
          <input
            value={slug}
            onChange={(event) => {
              setSlugTouched(true);
              setSlug(slugify(event.target.value));
            }}
            placeholder="slug"
            aria-label="Page slug"
            data-testid="new-page-slug"
            className="rounded-lg border border-neutral-300 px-3 py-2 font-mono text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900"
          />
          <button
            type="submit"
            disabled={!hydrated || busy || !name.trim() || !slug}
            data-testid="new-page-create"
            className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
          >
            Create
          </button>
        </div>
        {error && (
          <p role="alert" data-testid="pages-error" className="mt-2 text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}
      </form>

      {pages === null ? (
        <p className="mt-6 text-sm text-neutral-500">Loading pages…</p>
      ) : (
        <ul className="mt-6 divide-y divide-neutral-200 rounded-xl border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800" data-testid="pages-list">
          {pages.map((page) => (
            <li key={page.slug}>
              <Link
                href={`/editor/${page.slug}`}
                prefetch={false}
                data-testid={`page-row-${page.slug}`}
                className="flex items-center justify-between px-4 py-3 text-sm transition hover:bg-neutral-50 dark:hover:bg-neutral-900"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{page.name}</span>
                  <span className="block truncate font-mono text-xs text-neutral-500">/{page.slug}</span>
                </span>
                <span
                  className={`ml-4 shrink-0 rounded-full px-2 py-0.5 text-xs ${
                    page.is_published
                      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                      : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                  }`}
                >
                  {page.is_published ? `v${page.published_version} live` : 'not live yet'}
                </span>
              </Link>
            </li>
          ))}
          {pages.length === 0 && (
            <li className="px-4 py-6 text-center text-sm text-neutral-500">No pages yet — create one above.</li>
          )}
        </ul>
      )}
    </main>
  );
}
