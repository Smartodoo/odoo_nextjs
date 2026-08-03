'use client';

import BlockPropsForm from './BlockPropsForm';
import { blockLabel, type EditorBlock } from './defaults';

/**
 * The CUSTOMIZE tab (design v2, screen 3): the selected block's identity
 * chip, position controls and full props form. Selection comes from the
 * canvas (click) or from inserting a block; without one, a gentle hint.
 */
export default function CustomizePanel({
  block,
  index,
  count,
  disabled,
  onChange,
  onMove,
  onRemove,
}: {
  block: EditorBlock | null;
  index: number;
  count: number;
  disabled: boolean;
  onChange: (props: Record<string, unknown>) => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
}) {
  if (!block) {
    return (
      <p className="composer-hint" data-testid="customize-empty">
        Click a section on the page to edit it — or drag a new block in from
        the Blocks tab.
      </p>
    );
  }

  return (
    <div>
      <div className="mb-3 flex items-center gap-2" data-testid="customize-head">
        <span
          className="rounded px-2 py-0.5 text-[10px] font-bold tracking-wider"
          style={{ background: 'var(--cx-sel)', color: '#fff' }}
        >
          {blockLabel(block.type).toUpperCase()}
        </span>
        <span className="text-[11px]" style={{ color: 'var(--cx-mut)' }}>
          block {index + 1} of {count}
        </span>
        <span className="ml-auto flex gap-1.5">
          <button
            type="button"
            className="composer-iconbtn"
            title="Move up"
            disabled={disabled || index <= 0}
            onClick={() => onMove(-1)}
            data-testid="customize-up"
          >
            ↑
          </button>
          <button
            type="button"
            className="composer-iconbtn"
            title="Move down"
            disabled={disabled || index >= count - 1}
            onClick={() => onMove(1)}
            data-testid="customize-down"
          >
            ↓
          </button>
          <button
            type="button"
            className="composer-iconbtn danger"
            title="Remove block"
            disabled={disabled}
            onClick={onRemove}
            data-testid="customize-remove"
          >
            ✕
          </button>
        </span>
      </div>
      <div data-testid="block-form">
        <BlockPropsForm block={block} onChange={onChange} />
      </div>
      <p className="composer-hint">
        Click any text on the page to edit it in place. List items (FAQ,
        plans, quotes) are edited here.
      </p>
    </div>
  );
}
