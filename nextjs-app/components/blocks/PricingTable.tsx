import Link from 'next/link';
import type { BlockProps } from '@/lib/blocks';

const GRID_BY_COUNT = ['', 'md:grid-cols-1', 'md:grid-cols-2', 'md:grid-cols-3', 'md:grid-cols-2 xl:grid-cols-4'];

/**
 * `price` and `period` are marketing COPY (strings) that an editor typed —
 * there is no arithmetic here and there never will be. Real money comes from
 * a round-tripped sale.order, never from a content block.
 */
export default function PricingTable(props: BlockProps<'pricing_table'>) {
  const columns = GRID_BY_COUNT[Math.min(props.plans.length, 4)];
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mb-12 text-center text-3xl font-semibold tracking-tight text-balance sm:mb-16 sm:text-4xl">
            {props.title}
          </h2>
        )}
        <div className={`mx-auto grid max-w-5xl grid-cols-1 gap-6 ${columns}`}>
          {props.plans.map((plan, index) => (
            <div
              key={index}
              className={`flex flex-col rounded-2xl border p-8 transition ${
                plan.highlighted
                  ? 'border-transparent bg-neutral-50 shadow-xl ring-2 ring-brand dark:bg-neutral-900'
                  : 'border-neutral-200/80 hover:border-neutral-300 hover:shadow-md dark:border-neutral-800 dark:hover:border-neutral-700'
              }`}
            >
              <h3 className="text-base font-semibold tracking-tight">{plan.name}</h3>
              <p className="mt-4 text-4xl font-semibold tracking-tight">{plan.price}</p>
              {plan.period && (
                <p className="mt-1 text-sm text-neutral-500 dark:text-neutral-400">{plan.period}</p>
              )}
              {plan.features.length > 0 && (
                <ul className="mt-6 grow space-y-3 text-sm text-neutral-600 dark:text-neutral-400">
                  {plan.features.map((feature, featureIndex) => (
                    <li key={featureIndex} className="flex gap-3">
                      <span aria-hidden className="mt-0.5 text-brand">
                        ✓
                      </span>
                      <span>{feature}</span>
                    </li>
                  ))}
                </ul>
              )}
              {plan.cta && (
                <Link
                  href={plan.cta.href}
                  prefetch={false}
                  className={`mt-8 block rounded-full px-5 py-2.5 text-center text-sm font-medium transition ${
                    plan.highlighted
                      ? 'bg-neutral-900 text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-white'
                      : 'border border-neutral-300 hover:border-neutral-900 hover:bg-neutral-50 dark:border-neutral-700 dark:hover:border-neutral-100 dark:hover:bg-neutral-900'
                  }`}
                >
                  {plan.cta.label}
                </Link>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
