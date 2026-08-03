import type { BlockProps } from '@/lib/blocks';

export default function FeatureGrid(props: BlockProps<'feature_grid'>) {
  return (
    <section className="py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {(props.kicker || props.title) && (
          <div className="mx-auto mb-12 max-w-2xl text-center sm:mb-16">
            {props.kicker && <p className="kicker mb-4">{props.kicker}</p>}
            {props.title && (
              <h2
                className="text-3xl font-medium tracking-tight text-balance sm:text-4xl"
                style={{ color: 'var(--o-cc1-headings)' }}
              >
                {props.title}
              </h2>
            )}
          </div>
        )}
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
                <p className="mt-2 text-sm leading-6 opacity-70">
                  {item.text}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
