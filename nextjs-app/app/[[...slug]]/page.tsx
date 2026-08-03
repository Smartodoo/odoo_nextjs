import type { Metadata } from 'next';
import { draftMode } from 'next/headers';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import DraftCanvasBridge from '@/components/DraftCanvasBridge';
import { renderBlocks, type Block } from '@/components/blocks';
import { odooFetch, OdooApiError } from '@/lib/odoo';

type PageData = {
  slug: string;
  name: string;
  published_version: number;
  seo: { title: string; description: string; og_image: string };
  blocks: Block[];
};

type DraftData = {
  slug: string;
  name: string;
  draft: { schema_version: number; blocks: Block[] };
  draft_updated_at: string | null;
  published_version: number;
  is_published: boolean;
};

// Time-based fallback: if a revalidation webhook is ever lost, the page still
// self-heals within the hour. On-demand tag revalidation is the fast path.
export const revalidate = 3600;

function pathFrom(slug?: string[]) {
  return slug?.join('/') ?? 'home';
}

async function fetchPage(path: string) {
  return odooFetch<PageData>(`/api/v1/pages/${encodeURIComponent(path)}`, {
    tags: [`page:${path}`],
    revalidate,
  });
}

type Props = { params: Promise<{ slug?: string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const { isEnabled } = await draftMode();
  // A draft preview must never be indexed (spec §7). Next cannot set a
  // response header from a page, and <meta name="robots"> carries the same
  // crawler semantics as X-Robots-Tag.
  //
  // Computed BEFORE the fetch and returned on BOTH paths on purpose. A page
  // that has never been published — the COMMON case for a preview — 404s on
  // the published endpoint below, so returning a bare {} from the catch would
  // drop the noindex on exactly the previews that most need it.
  const robots = isEnabled ? { index: false, follow: false } : undefined;
  try {
    const page = await fetchPage(pathFrom(slug));
    return {
      title: page.seo.title,
      description: page.seo.description,
      robots,
      openGraph: page.seo.og_image ? { images: [page.seo.og_image] } : undefined,
    };
  } catch {
    // A missing page still has to render its 404; metadata is not the place
    // to decide that.
    return { robots };
  }
}

export default async function ComposedPage({ params }: Props) {
  const { slug } = await params;
  const path = pathFrom(slug);
  const { isEnabled } = await draftMode();

  if (isEnabled) {
    // Draft render: session-bound, uncached, editor-only. odooFetch with
    // forwardSession forces no-store, so no draft HTML enters any cache.
    let draft: DraftData;
    try {
      draft = await odooFetch<DraftData>(`/api/v1/pages/${encodeURIComponent(path)}/draft`, {
        forwardSession: true,
      });
    } catch (error) {
      // Not an editor any more / logged out / page gone: 401, 403 and 404 all
      // end the preview the same way, showing nothing private.
      if (error instanceof OdooApiError) notFound();
      throw error;
    }
    return (
      <main data-testid="draft-preview">
        <div className="sticky top-[57px] z-30 bg-amber-400 px-4 py-2 text-center text-sm font-medium text-amber-950">
          Draft preview — not public.{' '}
          <Link href="/api/draft/disable" prefetch={false} className="underline">
            Exit
          </Link>
        </div>
        {renderBlocks(draft.draft?.blocks ?? [], { anchors: true })}
        <DraftCanvasBridge />
      </main>
    );
  }

  let page: PageData;
  try {
    page = await fetchPage(path);
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  // No max-width wrapper on purpose: blocks own their width, so heroes and
  // stat bands bleed full-width while text blocks self-constrain.
  return <main>{renderBlocks(page.blocks ?? [])}</main>;
}
