import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

export default function Cta(props: BlockProps<'cta'>) {
  return (
    <section className="px-4 py-16 sm:px-6 sm:py-24 lg:px-8">
      <div className="cta-panel relative isolate mx-auto max-w-5xl overflow-hidden rounded-3xl bg-neutral-950 px-6 py-16 text-center text-white sm:px-16 sm:py-20">
        <h2 className="mx-auto max-w-2xl text-3xl font-semibold tracking-tight text-balance sm:text-4xl">
          {props.title}
        </h2>
        {props.text && (
          <p className="mx-auto mt-4 max-w-xl text-neutral-300 text-pretty">{props.text}</p>
        )}
        <Link
          href={props.button.href}
          prefetch={false}
          className="mt-9 inline-block rounded-full bg-white px-6 py-3 text-sm font-medium text-neutral-900 shadow-sm transition hover:bg-neutral-200"
        >
          {props.button.label}
        </Link>
      </div>
    </section>
  );
}
