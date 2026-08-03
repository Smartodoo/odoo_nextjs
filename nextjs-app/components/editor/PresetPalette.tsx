'use client';

import { PRESETS, type Preset } from './presets';

/**
 * One-click section presets (spec 2026-08-03). Inserting appends the
 * preset's blocks to the page; nothing is saved until the author saves, so
 * an unwanted insert is undone by removing the blocks or leaving the draft.
 */
export default function PresetPalette({
  onInsert,
  disabled,
}: {
  onInsert: (preset: Preset) => void;
  disabled: boolean;
}) {
  return (
    <section
      data-testid="preset-palette"
      className="mt-4 rounded-xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <h2 className="text-sm font-semibold">Start from a preset</h2>
      <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
        Appends a designed sequence of blocks.
      </p>
      <div className="mt-3 space-y-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            disabled={disabled}
            onClick={() => onInsert(preset)}
            data-testid={`preset-${preset.key}`}
            className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-left transition hover:border-neutral-900 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:border-neutral-100 dark:hover:bg-neutral-800"
          >
            <span className="block text-xs font-medium">{preset.name}</span>
            <span className="mt-0.5 block text-[11px] leading-4 text-neutral-500 dark:text-neutral-400">
              {preset.description}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
