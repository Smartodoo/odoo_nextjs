import type { Metadata } from 'next';

import PagesScreen from '@/components/editor/PagesScreen';

// Belt and braces with app/robots.ts, which already disallows /editor: a
// crawler that ignores robots.txt still gets the per-page directive.
export const metadata: Metadata = {
  title: 'Pages',
  robots: { index: false, follow: false },
};

export default function EditorIndexPage() {
  return <PagesScreen />;
}
