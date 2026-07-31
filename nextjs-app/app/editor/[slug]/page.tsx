import type { Metadata } from 'next';

import EditorShell from '@/components/editor/EditorShell';

export const metadata: Metadata = {
  title: 'Editor',
  robots: { index: false, follow: false },
};

/**
 * Thin server wrapper. Nothing is fetched here on purpose: the draft is
 * session-bound and editor-only, so it is read from the BROWSER with the
 * editor's own cookie. Fetching it server-side would either need the session
 * forwarded into a cacheable render or a privileged read — both are ways for a
 * draft to end up somewhere it should not be.
 */
export default async function EditorPage({ params }: { params: Promise<{ slug: string }> }) {
  // Next 16: route params are async.
  const { slug } = await params;
  return <EditorShell slug={slug} />;
}
