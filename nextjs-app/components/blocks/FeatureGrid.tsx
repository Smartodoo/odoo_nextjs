import type { BlockProps } from '@/lib/blocks';

export default function FeatureGrid(props: BlockProps<'feature_grid'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <h2 className="mx-auto mb-12 max-w-2xl text-center text-3xl font-semibold tracking-tight text-balance sm:mb-16 sm:text-4xl">
            {props.title}
          </h2>
        )}
        <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {props.items.map((item, index) => (
            <div
              key={index}
              className="rounded-2xl border border-neutral-200/80 p-6 transition duration-200 hover:-translate-y-0.5 hover:border-neutral-300 hover:shadow-md dark:border-neutral-800 dark:hover:border-neutral-700"
            >
              {item.icon && (
                <div
                  aria-hidden
                  className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-xl"
                >
                  {item.icon}
                </div>
              )}
              <h3 className="text-base font-semibold tracking-tight">{item.title}</h3>
              {item.text && (
                <p className="mt-2 text-sm leading-6 text-neutral-600 dark:text-neutral-400">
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
