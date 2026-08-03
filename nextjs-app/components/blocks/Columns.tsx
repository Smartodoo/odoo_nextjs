import Prose from './Prose';
import type { BlockProps } from '@/lib/blocks';

// Tailwind needs whole class names in the source to emit them, so the column
// count maps to a literal rather than an interpolated `sm:grid-cols-${n}`.
const GRID_BY_COUNT = ['', 'md:grid-cols-1', 'md:grid-cols-2', 'md:grid-cols-3', 'md:grid-cols-4'];

export default function Columns(props: BlockProps<'columns'>) {
  const columns = GRID_BY_COUNT[Math.min(props.columns.length, 4)];
  return (
    <section className="py-section">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        {props.kicker && <p className="kicker mb-10" data-editable="kicker">{props.kicker}</p>}
        <div className={`grid grid-cols-1 gap-10 ${columns}`}>
          {props.columns.map((column, index) => (
            <div key={index} className="border-t border-hairline pt-6">
              {column.heading && (
                <h3 className="mb-3 text-lg font-medium tracking-tight" style={{ color: 'var(--o-cc1-headings)' }}>{column.heading}</h3>
              )}
              <Prose html={column.html} className="opacity-70" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
