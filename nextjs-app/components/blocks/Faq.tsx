import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

/**
 * Native <details> accordion: no JS, so it works in the server-rendered HTML
 * and keeps the whole block out of the client bundle.
 */
export default function Faq(props: BlockProps<'faq'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mb-10 text-center text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
            {props.title}
          </h2>
        )}
        {/* A plain <div>, NOT a <dl>: a description list may only contain
            dt/dd/div, so <details> children made screen readers announce a
            list with zero terms. <details>/<summary> carries the
            question/answer semantics on its own. */}
        <div className="divide-y divide-neutral-200 border-y border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {props.items.map((item, index) => (
            <details key={index} className="group py-5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-medium">
                {item.q}
                <span
                  aria-hidden
                  className="text-xl leading-none text-neutral-400 transition-transform duration-200 group-open:rotate-45"
                >
                  +
                </span>
              </summary>
              <Prose
                html={item.a}
                className="mt-3 text-sm leading-6 text-neutral-600 dark:text-neutral-400"
              />
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
