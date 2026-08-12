import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

/**
 * Variants (spec 2026-08-03): `panel` is the inset rounded card, `band`
 * runs the cc5 surface edge to edge, `split` keeps the panel but lays copy
 * and button out as a row on large screens.
 */
export default function Cta(props: BlockProps<'cta'>) {
  const band = props.variant === 'band';
  const split = props.variant === 'split';

  const button = (
    <Link
      href={props.button.href}
      prefetch={false}
      className={`btn-theme-primary inline-block px-6 py-3 text-sm font-medium shadow-sm transition ${
        split ? '' : 'mt-9'
      }`}
    >
      {props.button.label}
    </Link>
  );

  const copy = (
    <div className={split ? 'max-w-2xl' : ''}>
      {props.kicker && <p className="kicker mb-4" data-editable="kicker">{props.kicker}</p>}
      <h2
        className={`text-title tracking-tight text-balance ${
          split ? '' : 'mx-auto max-w-2xl'
        }`}
        style={{ color: 'var(--primary-foreground)' }}
        data-editable="title"
      >
        {props.title}
      </h2>
      {props.text && (
        <p className={`mt-4 max-w-xl text-pretty opacity-80 ${split ? '' : 'mx-auto'}`} data-editable="text">
          {props.text}
        </p>
      )}
    </div>
  );

  if (band) {
    return (
      // The band owns the cc5 surface itself — full bleed, no radius.
      <section
        className="cta-panel relative isolate overflow-hidden border-y border-hairline"
        style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
      >
        <div className="mx-auto max-w-7xl px-4 py-section text-center sm:px-6 lg:px-8">
          {copy}
          {button}
        </div>
      </section>
    );
  }

  return (
    <section className="px-4 py-section-tight sm:px-6 lg:px-8">
      {/* The inverted panel reads cc5 — the theme's dark combination. */}
      <div
        className={`cta-panel relative isolate mx-auto max-w-5xl overflow-hidden rounded-3xl px-6 py-16 sm:px-16 sm:py-20 ${
          split
            ? 'flex flex-col items-start gap-8 text-left lg:flex-row lg:items-center lg:justify-between'
            : 'text-center'
        }`}
        style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
      >
        {copy}
        {split ? <div className="shrink-0">{button}</div> : button}
      </div>
    </section>
  );
}
