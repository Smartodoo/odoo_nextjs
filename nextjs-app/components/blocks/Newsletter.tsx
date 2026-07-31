import NewsletterIsland from '@/components/NewsletterIsland';
import type { BlockProps } from '@/lib/blocks';

/**
 * Server shell around the one interactive part. The copy is server-rendered
 * and cacheable; only the form is a client island.
 */
export default function Newsletter(props: BlockProps<'newsletter'>) {
  // Symmetric py-*, like the other 12 blocks: pb-only assumed this block
  // always sits last, and collided with the block above it mid-page.
  return (
    <section className="px-4 py-20 sm:px-6 sm:py-24 lg:px-8">
      <div className="mx-auto max-w-3xl rounded-3xl border border-neutral-200 px-6 py-14 text-center dark:border-neutral-800 sm:px-12">
        <h2 className="text-2xl font-semibold tracking-tight text-balance sm:text-3xl">
          {props.title || 'Subscribe to our newsletter'}
        </h2>
        {props.text && (
          <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-pretty text-neutral-600 dark:text-neutral-400">
            {props.text}
          </p>
        )}
        <NewsletterIsland />
      </div>
    </section>
  );
}
