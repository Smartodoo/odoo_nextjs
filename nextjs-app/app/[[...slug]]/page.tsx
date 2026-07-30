import { notFound } from 'next/navigation';
import { odooFetch, OdooApiError } from '@/lib/odoo';
import { renderBlock, type Block } from '@/components/blocks';

type PageData = { slug: string; name: string; blocks: Block[] };

// Time-based fallback: if a revalidation webhook is ever lost, the page still
// self-heals within the hour. On-demand tag revalidation is the fast path.
export const revalidate = 3600;

export default async function CmsPage({ params }: { params: Promise<{ slug?: string[] }> }) {
  const { slug } = await params;
  const path = slug?.join('/') ?? 'home';

  let page: PageData;
  try {
    page = await odooFetch<PageData>(`/api/v1/pages/${encodeURIComponent(path)}`, {
      tags: [`page:${path}`],
      revalidate,
    });
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }

  return <main className="mx-auto max-w-4xl px-4">{page.blocks.map(renderBlock)}</main>;
}
