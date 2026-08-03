import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

/**
 * Full-bleed opening statement. Blocks own their own width now (the page
 * route no longer wraps them), so the section spans the viewport and the
 * container inside it does the constraining.
 */
export default function Hero(props: BlockProps<'hero'>) {
  const centered = props.align === 'center';
  return (
    <section className="hero-surface relative isolate overflow-hidden border-b border-hairline">
      <div
        className={`mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28 lg:px-8 lg:py-32 ${
          centered ? 'text-center' : ''
        }`}
      >
        {props.kicker && (
          <p className={`kicker mb-5 ${centered ? 'mx-auto' : ''}`}>{props.kicker}</p>
        )}
        <h1
          className={`text-4xl font-medium leading-[1.08] tracking-tight text-balance sm:text-6xl lg:text-7xl ${
            centered ? 'mx-auto max-w-4xl' : 'max-w-4xl'
          }`}
          style={{ color: 'var(--o-cc1-headings)' }}
        >
          {props.title}
        </h1>

        {props.subtitle && (
          <p
            className={`mt-6 max-w-2xl text-lg leading-8 text-pretty opacity-70 sm:text-xl ${
              centered ? 'mx-auto' : ''
            }`}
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

        {props.image && (
          // Plain <img>, not next/image: the src is an Odoo /web/image/<id>
          // URL that already picks its variant server-side and cache-busts on
          // write, so the optimizer would only add a second cache with a
          // second invalidation problem in front of one that already works.
          <img
            src={props.image.url}
            alt={props.image.alt}
            loading="lazy"
            className="mx-auto mt-14 max-h-[520px] w-full max-w-5xl rounded-2xl object-cover shadow-2xl ring-1 ring-hairline"
          />
        )}
      </div>
    </section>
  );
}
