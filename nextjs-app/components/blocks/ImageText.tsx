import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

/**
 * The alternating narrative split. `image` is optional and the seeded
 * homepage ships BOTH of its splits without one, so the no-image path is the
 * common case, not the fallback: it renders a deliberate decorative panel
 * rather than an empty column.
 */
export default function ImageText(props: BlockProps<'image_text'>) {
  const flip = props.side === 'right';
  return (
    <section className="py-section">
      <div
        className={`mx-auto flex max-w-7xl flex-col items-center gap-10 px-4 sm:px-6 lg:flex-row lg:gap-16 lg:px-8 ${
          flip ? 'lg:flex-row-reverse' : ''
        }`}
      >
        <div className="w-full lg:w-1/2">
          {props.image ? (
            <img
              src={props.image.url}
              alt={props.image.alt}
              loading="lazy"
              className="aspect-[4/3] w-full rounded-2xl object-cover shadow-lg ring-1 ring-hairline"
            />
          ) : (
            <div
              aria-hidden
              className="decor-panel aspect-[4/3] w-full rounded-2xl border border-hairline"
            />
          )}
        </div>

        <div className="w-full lg:w-1/2">
          {props.kicker && <p className="kicker mb-4" data-editable="kicker">{props.kicker}</p>}
          <h2
            className="text-title tracking-tight text-balance"
            style={{ color: 'var(--o-cc1-headings)' }}
            data-editable="title"
          >
            {props.title}
          </h2>
          <Prose
            html={props.html}
            className="mt-5 text-base leading-7 opacity-70"
          />
        </div>
      </div>
    </section>
  );
}
