'use client';

import { BLOCK_TYPES, type BlockType } from '@/lib/blocks';
import { BLOCK_LABELS } from './defaults';

/**
 * The closed palette (locked decision D-4.1): exactly the 13 types Odoo
 * accepts, enumerated from `BLOCK_TYPES` rather than hand-listed, so a type
 * added to the registry cannot be missing here and a type removed from it
 * cannot linger as a button that always 422s.
 */
export default function BlockPalette({
  onAdd,
  disabled,
}: {
  onAdd: (type: BlockType) => void;
  disabled: boolean;
}) {
  return (
    <section
      data-testid="block-palette"
      className="rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <h2 className="text-sm font-semibold">Add a block</h2>
      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
        Appended to the end of the page.
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2">
        {BLOCK_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            disabled={disabled}
            onClick={() => onAdd(type)}
            data-testid={`palette-${type}`}
            className="rounded-lg border border-neutral-200 px-3 py-2 text-left text-xs font-medium transition hover:border-neutral-900 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:border-neutral-100 dark:hover:bg-neutral-800"
          >
            {BLOCK_LABELS[type]}
          </button>
        ))}
      </div>
    </section>
  );
}
