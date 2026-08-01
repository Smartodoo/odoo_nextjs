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
      className="stat-band relative isolate overflow-hidden py-16 sm:py-20"
      style={{ backgroundColor: 'var(--o-cc5-bg)', color: 'var(--o-cc5-text)' }}
    >
      <div className={`mx-auto grid max-w-7xl grid-cols-2 gap-y-10 px-4 text-center sm:px-6 lg:px-8 ${columns}`}>
        {props.items.map((item, index) => (
          <div key={index} className="px-2">
            <div className="text-4xl font-semibold tracking-tight sm:text-5xl">{item.value}</div>
            <div className="mt-2 text-sm opacity-70">{item.label}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
