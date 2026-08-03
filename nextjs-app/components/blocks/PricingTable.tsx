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
    <section className="py-section">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {(props.kicker || props.title) && (
          <div className="mb-12 text-center sm:mb-16">
            {props.kicker && <p className="kicker mb-4" data-editable="kicker">{props.kicker}</p>}
            {props.title && (
              <h2 className="text-title tracking-tight text-balance" data-editable="title">
                {props.title}
              </h2>
            )}
          </div>
        )}
        <div className={`mx-auto grid max-w-5xl grid-cols-1 gap-6 ${columns}`}>
          {props.plans.map((plan, index) => (
            <div
              key={index}
              className={`flex flex-col p-8 ${
                plan.highlighted
                  ? 'rounded-2xl bg-surface shadow-xl ring-2 ring-brand'
                  : 'border-t border-hairline'
              }`}
              style={plan.highlighted ? { color: 'var(--o-cc2-text)' } : undefined}
            >
              <h3 className="kicker">{plan.name}</h3>
              <p className="mt-5 font-heading text-4xl font-medium tracking-tight">{plan.price}</p>
              {plan.period && (
                <p className="mt-1 text-sm opacity-60">{plan.period}</p>
              )}
              {plan.features.length > 0 && (
                <ul className="mt-6 grow space-y-3 text-sm opacity-70">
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
                  className={`mt-8 block px-5 py-2.5 text-center text-sm font-medium transition ${
                    plan.highlighted ? 'btn-theme-primary' : 'btn-theme-secondary'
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
