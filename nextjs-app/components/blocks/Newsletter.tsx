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
    <section className="px-4 py-section sm:px-6 lg:px-8">
      <div className="mx-auto max-w-3xl rounded-3xl border border-hairline px-6 py-14 text-center sm:px-12">
        {props.kicker && <p className="kicker mb-4" data-editable="kicker">{props.kicker}</p>}
        <h2 className="text-2xl font-medium tracking-tight text-balance sm:text-3xl" data-editable="title">
          {props.title || 'Subscribe to our newsletter'}
        </h2>
        {props.text && (
          <p className="mx-auto mt-3 max-w-md text-sm leading-6 text-pretty opacity-70" data-editable="text">
            {props.text}
          </p>
        )}
        <NewsletterIsland />
      </div>
    </section>
  );
}
