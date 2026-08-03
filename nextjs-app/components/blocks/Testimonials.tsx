import type { BlockProps } from '@/lib/blocks';

export default function Testimonials(props: BlockProps<'testimonials'>) {
  return (
    <section className="py-20 sm:py-28">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10">{props.kicker}</p>}
        <div className="grid grid-cols-1 gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
          {props.items.map((item, index) => (
            <figure key={index} className="flex flex-col border-t border-hairline pt-6">
              <blockquote className="grow font-heading text-lg font-medium leading-7 text-balance">
                “{item.quote}”
              </blockquote>
              <figcaption className="mt-6 text-sm">
                <span className="block font-medium">{item.author}</span>
                {item.role && <span className="kicker mt-1 block">{item.role}</span>}
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}
