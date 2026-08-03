import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

/**
 * Native <details> accordion: no JS, so it works in the server-rendered HTML
 * and keeps the whole block out of the client bundle.
 */
export default function Faq(props: BlockProps<'faq'>) {
  return (
    <section className="py-section">
      <div className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-4 text-center" data-editable="kicker">{props.kicker}</p>}
        {props.title && (
          <h2
            className="mb-10 text-center text-title tracking-tight text-balance"
            style={{ color: 'var(--o-cc1-headings)' }}
            data-editable="title"
          >
            {props.title}
          </h2>
        )}
        {/* A plain <div>, NOT a <dl>: a description list may only contain
            dt/dd/div, so <details> children made screen readers announce a
            list with zero terms. <details>/<summary> carries the
            question/answer semantics on its own. */}
        <div className="divide-y divide-hairline border-y border-hairline">
          {props.items.map((item, index) => (
            <details key={index} className="group py-5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded font-heading text-base font-medium focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--brand)]">
                {item.q}
                <span
                  aria-hidden
                  className="text-xl leading-none opacity-50 transition-transform duration-200 group-open:rotate-45"
                >
                  +
                </span>
              </summary>
              <Prose
                html={item.a}
                className="mt-3 text-sm leading-6 opacity-70"
              />
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
