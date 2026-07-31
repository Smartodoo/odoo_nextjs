import type { BlockProps } from '@/lib/blocks';

export default function Testimonials(props: BlockProps<'testimonials'>) {
  return (
    <section className="py-16 sm:py-24">
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-6 px-4 sm:px-6 md:grid-cols-2 lg:grid-cols-3 lg:px-8">
        {props.items.map((item, index) => (
          <figure
            key={index}
            className="flex flex-col rounded-2xl border border-neutral-200/80 p-6 transition duration-200 hover:border-neutral-300 hover:shadow-md dark:border-neutral-800 dark:hover:border-neutral-700"
          >
            <span aria-hidden className="text-3xl leading-none text-brand">&ldquo;</span>
            <blockquote className="mt-2 grow text-sm leading-6 text-neutral-700 dark:text-neutral-300">
              {item.quote}
            </blockquote>
            <figcaption className="mt-6 flex items-center gap-3 text-sm">
              <span
                aria-hidden
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-brand/10 text-xs font-semibold uppercase text-brand"
              >
                {item.author.trim().charAt(0)}
              </span>
              <span>
                <span className="block font-medium">{item.author}</span>
                {item.role && (
                  <span className="block text-neutral-500 dark:text-neutral-400">{item.role}</span>
                )}
              </span>
            </figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}
