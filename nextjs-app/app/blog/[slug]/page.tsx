import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { OdooApiError } from '@/lib/odoo';
import { getPost, idFromSlug } from '@/lib/content';
import Prose from '@/components/blocks/Prose';

export const revalidate = 3600;
type Props = { params: Promise<{ slug: string }> };

async function load(slug: string) {
  const id = idFromSlug(slug);
  if (!id) notFound();
  try {
    return await getPost(slug, id);
  } catch (error) {
    if (error instanceof OdooApiError && error.status === 404) notFound();
    throw error;
  }
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const id = idFromSlug(slug);
  if (!id) return {};
  try {
    const post = await getPost(slug, id);
    return {
      title: post.seo.title,
      description: post.seo.description || post.subtitle,
      openGraph: post.seo.og_image ? { images: [post.seo.og_image] } : undefined,
    };
  } catch {
    // A missing post still has to render its 404; metadata is not the place
    // to decide that.
    return {};
  }
}

export default async function BlogPostPage({ params }: Props) {
  const { slug } = await params;
  const post = await load(slug);
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-12 sm:px-6">
      <p className="text-sm text-neutral-500">
        {post.blog?.name}{post.author_name ? ` · ${post.author_name}` : ''}
      </p>
      <h1 className="mt-2 text-4xl font-semibold tracking-tight" data-testid="post-title">
        {post.name}
      </h1>
      {post.subtitle && <p className="mt-3 text-lg text-neutral-600 dark:text-neutral-400">{post.subtitle}</p>}
      {post.cover_image && (
        <img src={post.cover_image} alt="" className="mt-8 w-full rounded-2xl object-cover" />
      )}
      {/* Odoo sanitizes this HTML on the way out (controllers/blog.py); Prose
          is the single dangerouslySetInnerHTML sink in the app. */}
      <Prose html={post.content} className="mt-10" />
      {post.tags.length > 0 && (
        <div className="mt-10 flex flex-wrap gap-2">
          {post.tags.map((tag) => (
            <span key={tag.id}
              className="rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600 dark:border-neutral-800 dark:text-neutral-400">
              {tag.name}
            </span>
          ))}
        </div>
      )}
    </main>
  );
}
