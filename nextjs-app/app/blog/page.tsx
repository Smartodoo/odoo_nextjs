import Link from 'next/link';
import type { Metadata } from 'next';
import { listPosts } from '@/lib/content';

export const revalidate = 3600;
export const metadata: Metadata = { title: 'Blog' };

function formatDate(value: string | null) {
  if (!value) return '';
  return new Date(value.replace(' ', 'T') + 'Z').toLocaleDateString('en', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}

export default async function BlogIndex() {
  const { items } = await listPosts();
  return (
    <main className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
      <header className="mb-12 border-b border-hairline pb-8">
        <p className="kicker mb-3">The journal</p>
        <h1 className="text-4xl font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>Blog</h1>
      </header>
      {items.length === 0 ? (
        <p className="py-24 text-center opacity-60">No posts yet.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3"
            data-testid="blog-grid">
          {items.map((post) => (
            <li key={post.id} className="group">
              <Link href={`/blog/${post.slug}`} className="block">
                {/* The frame is conditional, not just the <img>: the API only
                    publishes /web/image/ covers, so most posts have none and an
                    always-rendered box is a column of empty grey rectangles. */}
                {post.cover_image && (
                  <div className="mb-4 aspect-[16/9] overflow-hidden rounded-xl bg-surface" style={{ color: 'var(--o-cc2-text)' }}>
                    {/* Plain <img>: the src is an Odoo-served /web/image/... URL
                        that already cache-busts on write_date. */}
                    <img src={post.cover_image} alt="" loading="lazy"
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />
                  </div>
                )}
                <div className="kicker flex items-center gap-3">
                  {post.blog && <span>{post.blog.name}</span>}
                  <time>{formatDate(post.post_date)}</time>
                </div>
                <h2 className="mt-3 font-heading text-xl font-medium group-hover:underline group-hover:underline-offset-4">
                  {post.name}
                </h2>
                {post.teaser && (
                  <p className="mt-2 line-clamp-2 text-sm opacity-70">{post.teaser}</p>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
