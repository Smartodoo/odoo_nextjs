import type { Metadata } from 'next';

import ThemePanel from '@/components/editor/ThemePanel';

// Belt and braces with app/robots.ts, which already disallows /editor: a
// crawler that ignores robots.txt still gets the per-page directive.
export const metadata: Metadata = {
  title: 'Theme',
  robots: { index: false, follow: false },
};

/**
 * Thin server wrapper, same contract as the page editor: nothing is fetched
 * here. The theme draft is editor-only and session-bound, so it is read from
 * the BROWSER with the editor's own cookie; a 401/403 renders the denied
 * screen inside ThemePanel.
 */
export default function EditorThemePage() {
  return <ThemePanel />;
}
