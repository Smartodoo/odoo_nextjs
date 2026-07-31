import type { BlockProps } from '@/lib/blocks';

/**
 * Social-proof band. Every logo on the seeded homepage ships WITHOUT an
 * image, so the wordmark fallback is a first-class rendering, not a
 * placeholder: name set in small caps at low contrast reads as intentional.
 */
export default function LogoStrip(props: BlockProps<'logo_strip'>) {
  return (
    <section className="border-b border-neutral-200 bg-neutral-50/60 py-12 dark:border-neutral-800 dark:bg-neutral-900/30">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.title && (
          <p className="mb-8 text-center text-xs font-semibold uppercase tracking-[0.2em] text-neutral-500 dark:text-neutral-400">
            {props.title}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-x-10 gap-y-6 sm:gap-x-14">
          {props.logos.map((logo, index) =>
            logo.image ? (
              <img
                key={index}
                src={logo.image.url}
                alt={logo.image.alt || logo.name}
                loading="lazy"
                className="h-8 w-auto opacity-70 grayscale transition hover:opacity-100 hover:grayscale-0"
              />
            ) : (
              <span
                key={index}
                className="text-lg font-semibold uppercase tracking-wide text-neutral-400 transition hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300"
              >
                {logo.name}
              </span>
            ),
          )}
        </div>
      </div>
    </section>
  );
}
