import type { BlockProps } from '@/lib/blocks';

// Whole class names only — Tailwind cannot see an interpolated column count.
const GRID_BY_COUNT = [
  '',
  'sm:grid-cols-1',
  'sm:grid-cols-2',
  'sm:grid-cols-3',
  'sm:grid-cols-2 lg:grid-cols-4',
  'sm:grid-cols-3 lg:grid-cols-5',
  'sm:grid-cols-3 lg:grid-cols-6',
  'sm:grid-cols-4 lg:grid-cols-7',
  'sm:grid-cols-4 lg:grid-cols-8',
];

/** The one full-bleed dark band on the page — it breaks the white rhythm. */
export default function Stats(props: BlockProps<'stats'>) {
  const columns = GRID_BY_COUNT[Math.min(props.items.length, 8)];
  return (
    <section
      className="stat-band relative isolate overflow-hidden py-section-tight"
      style={{ backgroundColor: 'var(--primary)', color: 'var(--primary-foreground)' }}
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10 text-center" data-editable="kicker">{props.kicker}</p>}
        <div className={`grid grid-cols-2 gap-y-10 divide-x divide-hairline text-center ${columns}`}>
          {props.items.map((item, index) => (
            <div key={index} className="px-2">
              <div className="font-heading text-4xl font-medium tracking-tight sm:text-5xl">{item.value}</div>
              <div className="kicker mt-3">{item.label}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
