import type { BlockProps } from '@/lib/blocks';

/**
 * Variants (spec 2026-08-03): `grid` is the three-up quote wall;
 * `spotlight` sets the FIRST quote large and centered, with any remaining
 * quotes in a smaller grid beneath it.
 */
export default function Testimonials(props: BlockProps<'testimonials'>) {
  const spotlight = props.variant === 'spotlight';
  const [first, ...rest] = props.items;

  const card = (item: (typeof props.items)[number], index: number) => (
    <figure key={index} className="flex flex-col border-t border-hairline pt-6">
      <blockquote className="grow font-heading text-lg font-medium leading-7 text-balance">
        “{item.quote}”
      </blockquote>
      <figcaption className="mt-6 text-sm">
        <span className="block font-medium">{item.author}</span>
        {item.role && <span className="kicker mt-1 block">{item.role}</span>}
      </figcaption>
    </figure>
  );

  if (spotlight && first) {
    return (
      <section className="py-section">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          {props.kicker && <p className="kicker mb-10 text-center" data-editable="kicker">{props.kicker}</p>}
          <figure className="mx-auto max-w-3xl text-center">
            <blockquote
              className="font-heading text-2xl font-medium leading-snug text-balance sm:text-3xl"
              style={{ color: 'var(--o-cc1-headings)' }}
            >
              “{first.quote}”
            </blockquote>
            <figcaption className="mt-8 text-sm">
              <span className="block font-medium">{first.author}</span>
              {first.role && <span className="kicker mt-1 block">{first.role}</span>}
            </figcaption>
          </figure>
          {rest.length > 0 && (
            <div className="mt-16 grid grid-cols-1 gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
              {rest.map(card)}
            </div>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="py-section">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10" data-editable="kicker">{props.kicker}</p>}
        <div className="grid grid-cols-1 gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
          {props.items.map(card)}
        </div>
      </div>
    </section>
  );
}
