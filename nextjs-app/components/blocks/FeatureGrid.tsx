import type { BlockProps } from '@/lib/blocks';

/**
 * Variants (spec 2026-08-03): `grid` is the three-up card grid, `rows` is a
 * narrow single-column list with the icon beside the copy — better for
 * long, explanatory feature text.
 */
export default function FeatureGrid(props: BlockProps<'feature_grid'>) {
  const rows = props.variant === 'rows';
  return (
    <section className="py-section">
      <div className={`mx-auto px-4 sm:px-6 lg:px-8 ${rows ? 'max-w-3xl' : 'max-w-7xl'}`}>
        {(props.kicker || props.title) && (
          <div className={`mb-12 sm:mb-16 ${rows ? '' : 'mx-auto max-w-2xl text-center'}`}>
            {props.kicker && <p className="kicker mb-4" data-editable="kicker">{props.kicker}</p>}
            {props.title && (
              <h2
                className="text-title tracking-tight text-balance"
                style={{ color: 'var(--o-cc1-headings)' }}
                data-editable="title"
              >
                {props.title}
              </h2>
            )}
          </div>
        )}
        {rows ? (
          <div className="divide-y divide-hairline border-t border-hairline">
            {props.items.map((item, index) => (
              <div key={index} className="flex gap-5 py-6">
                {item.icon && (
                  <div aria-hidden className="text-2xl leading-none">
                    {item.icon}
                  </div>
                )}
                <div>
                  <h3 className="text-base font-medium tracking-tight">{item.title}</h3>
                  {item.text && (
                    <p className="mt-2 text-sm leading-6 opacity-70">{item.text}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
            {props.items.map((item, index) => (
              <div key={index} className="border-t border-hairline pt-6">
                {item.icon && (
                  <div aria-hidden className="mb-4 text-2xl">
                    {item.icon}
                  </div>
                )}
                <h3 className="text-base font-medium tracking-tight">{item.title}</h3>
                {item.text && (
                  <p className="mt-2 text-sm leading-6 opacity-70">{item.text}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
