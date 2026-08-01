import type { Metadata } from 'next';
import Link from 'next/link';

import PagePicker from '@/components/editor/PagePicker';

// Belt and braces with app/robots.ts, which already disallows /editor: a
// crawler that ignores robots.txt still gets the per-page directive.
export const metadata: Metadata = {
  title: 'Editor',
  robots: { index: false, follow: false },
};

export default function EditorIndexPage() {
  return (
    <main className="mx-auto w-full max-w-lg px-4 py-16">
      <h1 className="text-xl font-semibold">Page composer</h1>
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
        Open a composed page by its slug. Editing requires an editor account.
      </p>
      <PagePicker />
      <p className="mt-6 flex gap-4 text-sm">
        <Link href="/editor/home" prefetch={false} className="underline" data-testid="editor-link-home">
          Edit the homepage
        </Link>
        <Link href="/editor/theme" prefetch={false} className="underline" data-testid="editor-theme-link">
          Theme
        </Link>
      </p>
    </main>
  );
}
