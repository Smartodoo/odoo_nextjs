import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

export default function RichText(props: BlockProps<'rich_text'>) {
  // Nothing to say, nothing to reserve space for (a legacy row whose prop
  // shape this build no longer knows lands here as an empty string).
  if (!props.html) return null;
  return (
    <section className="py-12 sm:py-16">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        <Prose html={props.html} className="text-base leading-7 text-neutral-700 dark:text-neutral-300" />
      </div>
    </section>
  );
}
