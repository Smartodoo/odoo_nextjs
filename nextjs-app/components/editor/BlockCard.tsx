'use client';

import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { ReactNode } from 'react';

import { isBlockType } from '@/lib/blocks';
import { blockLabel, summarize, type EditorBlock } from './defaults';

/**
 * One row in the block list.
 *
 * Drag-and-drop is the pleasant path; the Up/Down buttons are the RELIABLE one
 * and the path the e2e reorder spec drives. A pointer-sensor drag is a
 * synthetic gesture that depends on the browser's pointer-event timing, so
 * keeping keyboard-and-click reordering as a first-class control is both an
 * accessibility requirement and what makes the behaviour testable at all.
 *
 * The expanded props form is passed in as `children` rather than built here:
 * the card owns layout and ordering, `BlockPropsForm` owns the fields.
 */
export default function BlockCard({
  block,
  index,
  count,
  expanded,
  disabled,
  onToggle,
  onMove,
  onRemove,
  children,
}: {
  block: EditorBlock;
  index: number;
  count: number;
  expanded: boolean;
  disabled: boolean;
  onToggle: () => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  children?: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id: block.id });
  const supported = isBlockType(block.type);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      data-testid="block-card"
      data-block-id={block.id}
      data-block-type={block.type}
      className={`rounded-xl border bg-white dark:bg-neutral-900 ${
        isDragging ? 'z-10 border-neutral-900 shadow-lg dark:border-neutral-100' : 'border-neutral-200 dark:border-neutral-800'
      }`}
    >
      <div className="flex items-start gap-2 p-3">
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Drag ${blockLabel(block.type)}`}
          data-testid="block-drag"
          className="mt-0.5 cursor-grab rounded px-1.5 py-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700 dark:hover:bg-neutral-800 dark:hover:text-neutral-200"
        >
          ⠿
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold" data-testid="block-type">
              {blockLabel(block.type)}
            </span>
            {!supported && (
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                unsupported
              </span>
            )}
          </div>
          <p
            className="truncate text-xs text-neutral-500 dark:text-neutral-400"
            data-testid="block-summary"
          >
            {supported
              ? summarize(block) || '—'
              : 'This build does not know this block type; remove it before saving.'}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            disabled={disabled || index === 0}
            onClick={() => onMove(-1)}
            aria-label="Move block up"
            data-testid="block-up"
            className="rounded border border-neutral-200 px-2 py-1 text-xs transition hover:bg-neutral-50 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
          >
            ↑
          </button>
          <button
            type="button"
            disabled={disabled || index === count - 1}
            onClick={() => onMove(1)}
            aria-label="Move block down"
            data-testid="block-down"
            className="rounded border border-neutral-200 px-2 py-1 text-xs transition hover:bg-neutral-50 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
          >
            ↓
          </button>
          <button
            type="button"
            disabled={disabled || !supported}
            onClick={onToggle}
            aria-expanded={expanded}
            data-testid="block-edit"
            className="rounded border border-neutral-200 px-2 py-1 text-xs transition hover:bg-neutral-50 disabled:opacity-40 dark:border-neutral-700 dark:hover:bg-neutral-800"
          >
            {expanded ? 'Close' : 'Edit'}
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={onRemove}
            data-testid="block-remove"
            className="rounded border border-red-200 px-2 py-1 text-xs text-red-700 transition hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
          >
            Remove
          </button>
        </div>
      </div>

      {expanded && children ? (
        <div
          className="border-t border-neutral-200 p-4 dark:border-neutral-800"
          data-testid="block-form"
        >
          {children}
        </div>
      ) : null}
    </li>
  );
}
