import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

export default function Cta(props: BlockProps<'cta'>) {
  return (
    <section className="px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
      {/* The inverted panel reads cc5 — the theme's dark combination. */}
      <div
        className="cta-panel relative isolate mx-auto max-w-5xl overflow-hidden rounded-3xl px-6 py-16 text-center sm:px-16 sm:py-20"
        style={{ backgroundColor: 'var(--o-cc5-bg)', color: 'var(--o-cc5-text)' }}
      >
        {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
        <h2
          className="mx-auto max-w-2xl text-3xl font-medium tracking-tight text-balance sm:text-4xl"
          style={{ color: 'var(--o-cc5-headings)' }}
        >
          {props.title}
        </h2>
        {props.text && (
          <p className="mx-auto mt-4 max-w-xl text-pretty opacity-80">{props.text}</p>
        )}
        <Link
          href={props.button.href}
          prefetch={false}
          className="btn-theme-primary mt-9 inline-block px-6 py-3 text-sm font-medium shadow-sm transition"
        >
          {props.button.label}
        </Link>
      </div>
    </section>
  );
}
