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
    <section className="hero-surface relative isolate overflow-hidden border-b border-neutral-200 dark:border-neutral-800">
      <div
        className={`mx-auto max-w-7xl px-4 py-20 sm:px-6 sm:py-28 lg:px-8 lg:py-32 ${
          centered ? 'text-center' : ''
        }`}
      >
        <h1
          className={`text-4xl font-semibold leading-[1.05] tracking-tight text-balance sm:text-6xl lg:text-7xl ${
            centered ? 'mx-auto max-w-4xl' : 'max-w-4xl'
          }`}
        >
          {props.title}
        </h1>

        {props.subtitle && (
          <p
            className={`mt-6 max-w-2xl text-lg leading-8 text-pretty text-neutral-600 dark:text-neutral-400 sm:text-xl ${
              centered ? 'mx-auto' : ''
            }`}
          >
            {props.subtitle}
          </p>
        )}

        {(props.primary_cta || props.secondary_cta) && (
          <div
            className={`mt-10 flex flex-wrap items-center gap-3 sm:gap-4 ${
              centered ? 'justify-center' : ''
            }`}
          >
            {props.primary_cta && (
              <Link
                href={props.primary_cta.href}
                prefetch={false}
                className="rounded-full bg-neutral-900 px-6 py-3 text-sm font-medium text-white shadow-sm transition hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white"
              >
                {props.primary_cta.label}
              </Link>
            )}
            {props.secondary_cta && (
              <Link
                href={props.secondary_cta.href}
                prefetch={false}
                className="rounded-full border border-neutral-300 px-6 py-3 text-sm font-medium transition hover:border-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:border-neutral-100 dark:hover:bg-neutral-900"
              >
                {props.secondary_cta.label}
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
            className="mx-auto mt-14 max-h-[520px] w-full max-w-5xl rounded-2xl object-cover shadow-2xl ring-1 ring-neutral-900/10 dark:ring-white/10"
          />
        )}
      </div>
    </section>
  );
}
