import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

/**
 * Full-bleed opening statement. Blocks own their own width now (the page
 * route no longer wraps them), so the section spans the viewport and the
 * container inside it does the constraining.
 *
 * Variants (spec 2026-08-03): `standard` stacks media under the copy,
 * `split` puts copy and media side by side on large screens, `minimal` is a
 * compact opener. A variant changes LAYOUT only — colour, font and radius
 * still come from the theme variables.
 */
export default function Hero(props: BlockProps<'hero'>) {
  const split = props.variant === 'split';
  const minimal = props.variant === 'minimal';
  // Split reads left-to-right by construction; centering only applies to the
  // stacked layouts.
  const centered = props.align === 'center' && !split;

  const media = props.image && (
    // Plain <img>, not next/image: the src is an Odoo /web/image/<id>
    // URL that already picks its variant server-side and cache-busts on
    // write, so the optimizer would only add a second cache with a
    // second invalidation problem in front of one that already works.
    <img
      src={props.image.url}
      alt={props.image.alt}
      loading="lazy"
      className={
        split
          ? 'max-h-[520px] w-full rounded-2xl object-cover shadow-2xl ring-1 ring-hairline'
          : `mx-auto w-full max-w-5xl rounded-2xl object-cover shadow-2xl ring-1 ring-hairline ${
              minimal ? 'mt-10 max-h-[360px]' : 'mt-14 max-h-[520px]'
            }`
      }
    />
  );

  const copy = (
    <>
      {props.kicker && (
        <p className={`kicker mb-5 ${centered ? 'mx-auto' : ''}`} data-editable="kicker">{props.kicker}</p>
      )}
      <h1
        className={`tracking-tight text-balance ${
          minimal ? 'text-title' : 'text-display'
        } ${centered ? 'mx-auto max-w-4xl' : 'max-w-4xl'}`}
        style={{ color: 'var(--o-cc1-headings)' }}
        data-editable="title"
      >
        {props.title}
      </h1>

      {props.subtitle && (
        <p
          className={`mt-6 max-w-2xl leading-8 text-pretty opacity-70 ${
            minimal ? 'text-base sm:text-lg' : 'text-lg sm:text-xl'
          } ${centered ? 'mx-auto' : ''}`}
          data-editable="subtitle"
        >
          {props.subtitle}
        </p>
      )}

      {(props.primary_cta || props.secondary_cta) && (
        <div
          className={`mt-10 flex flex-wrap items-center gap-4 sm:gap-6 ${
            centered ? 'justify-center' : ''
          }`}
        >
          {props.primary_cta && (
            <Link
              href={props.primary_cta.href}
              prefetch={false}
              className="btn-theme-primary px-6 py-3 text-sm font-medium shadow-sm transition"
            >
              {props.primary_cta.label}
            </Link>
          )}
          {props.secondary_cta && (
            <Link
              href={props.secondary_cta.href}
              prefetch={false}
              className="link-editorial text-sm font-medium"
            >
              {props.secondary_cta.label} <span aria-hidden>→</span>
            </Link>
          )}
        </div>
      )}
    </>
  );

  return (
    <section className="hero-surface relative isolate overflow-hidden border-b border-hairline">
      <div
        className={`mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 ${
          minimal ? 'py-section-tight' : 'py-section'
        } ${centered ? 'text-center' : ''}`}
      >
        {split ? (
          <div className="grid items-center gap-12 lg:grid-cols-2 lg:gap-16">
            <div>{copy}</div>
            {media}
          </div>
        ) : (
          <>
            {copy}
            {media}
          </>
        )}
      </div>
    </section>
  );
}
