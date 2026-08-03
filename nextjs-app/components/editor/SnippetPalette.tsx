'use client';

import { useState } from 'react';

import type { BlockType } from '@/lib/blocks';
import { BLOCK_LABELS } from './defaults';
import { PRESETS, type Preset } from './presets';

/**
 * The BLOCKS tab (design v2, screen 2): categorized snippet tiles with
 * pictograms, searchable, draggable onto the canvas and clickable (inserts
 * after the current selection). The drag payload's MIME type is the contract
 * with DraftCanvasBridge — one custom type, so foreign drags are ignored.
 */

export const DRAG_MIME = 'application/x-composer';

const CATEGORIES: { name: string; types: BlockType[] }[] = [
  { name: 'Structure', types: ['hero', 'image_text', 'columns', 'feature_grid', 'stats', 'cta'] },
  { name: 'Content', types: ['rich_text', 'testimonials', 'pricing_table', 'faq', 'logo_strip', 'newsletter'] },
  { name: 'Commerce', types: ['product_grid'] },
];

/** Mini-pictograms, one per block type (mirrors the approved mockup). */
function Pictogram({ type }: { type: BlockType }) {
  const bar = '#4c4655';
  const soft = '#726c7c';
  const pop = '#8b7cf8';
  const art: Record<BlockType, React.ReactNode> = {
    hero: (
      <>
        <rect x="3" y="4" width="22" height="3.4" rx="1" fill={soft} />
        <rect x="3" y="10" width="30" height="2" rx="1" fill={bar} />
        <rect x="3" y="16" width="11" height="5" rx="2.5" fill={pop} />
      </>
    ),
    image_text: (
      <>
        <rect x="3" y="4" width="16" height="18" rx="1.5" fill={soft} />
        <rect x="22" y="7" width="15" height="2.4" rx="1" fill={bar} />
        <rect x="22" y="12" width="15" height="2.4" rx="1" fill={bar} />
        <rect x="22" y="17" width="9" height="2.4" rx="1" fill={bar} />
      </>
    ),
    columns: (
      <>
        <rect x="3" y="3" width="34" height="8" rx="1.5" fill={bar} />
        <rect x="3" y="14" width="34" height="8" rx="1.5" fill={bar} />
      </>
    ),
    feature_grid: (
      <>
        <rect x="3" y="4" width="10" height="18" rx="1.5" fill={bar} />
        <rect x="15" y="4" width="10" height="18" rx="1.5" fill={bar} />
        <rect x="27" y="4" width="10" height="18" rx="1.5" fill={bar} />
      </>
    ),
    stats: (
      <text x="7" y="17" fontSize="10" fill="#9a94a3" fontWeight="700">45 91</text>
    ),
    cta: <rect x="6" y="8" width="28" height="10" rx="5" fill={pop} opacity=".85" />,
    rich_text: (
      <>
        <rect x="4" y="5" width="32" height="2.2" rx="1" fill={bar} />
        <rect x="4" y="10" width="32" height="2.2" rx="1" fill={bar} />
        <rect x="4" y="15" width="22" height="2.2" rx="1" fill={bar} />
      </>
    ),
    testimonials: (
      <text x="10" y="19" fontSize="15" fill={soft} fontFamily="Georgia, serif">“ ”</text>
    ),
    pricing_table: (
      <>
        <rect x="5" y="4" width="13" height="18" rx="2" fill={bar} />
        <rect x="21" y="4" width="13" height="18" rx="2" fill={soft} />
      </>
    ),
    faq: (
      <>
        <rect x="4" y="5" width="24" height="2.4" rx="1" fill={bar} />
        <rect x="4" y="11" width="28" height="2.4" rx="1" fill={soft} />
        <rect x="4" y="17" width="20" height="2.4" rx="1" fill={bar} />
      </>
    ),
    logo_strip: (
      <>
        <circle cx="10" cy="13" r="5" fill={bar} />
        <circle cx="21" cy="13" r="5" fill={bar} />
        <circle cx="32" cy="13" r="5" fill={bar} />
      </>
    ),
    newsletter: (
      <>
        <rect x="5" y="8" width="20" height="9" rx="2" fill={bar} />
        <rect x="27" y="8" width="8" height="9" rx="2" fill={pop} />
      </>
    ),
    product_grid: (
      <>
        <rect x="3" y="4" width="10" height="12" rx="1.5" fill={soft} />
        <rect x="15" y="4" width="10" height="12" rx="1.5" fill={soft} />
        <rect x="27" y="4" width="10" height="12" rx="1.5" fill={soft} />
        <rect x="3" y="18" width="10" height="2" rx="1" fill={bar} />
        <rect x="15" y="18" width="10" height="2" rx="1" fill={bar} />
      </>
    ),
  };
  return <svg viewBox="0 0 40 26" className="h-full w-full">{art[type]}</svg>;
}

export default function SnippetPalette({
  onInsertBlock,
  onInsertPreset,
  onDragEnd,
  disabled,
}: {
  onInsertBlock: (type: BlockType) => void;
  onInsertPreset: (preset: Preset) => void;
  /** Fired when a tile drag finishes (dropped OR cancelled) — the canvas
   *  clears its drop zones on this signal. */
  onDragEnd: () => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const matches = (label: string) => !q || label.toLowerCase().includes(q);

  return (
    <div data-testid="block-palette">
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Search for a block (e.g. hero, pricing…)"
        data-testid="palette-search"
        className="composer-input mb-1 w-full italic"
      />
      {CATEGORIES.map((category) => {
        const visible = category.types.filter((type) => matches(BLOCK_LABELS[type]));
        if (!visible.length) return null;
        return (
          <div key={category.name}>
            <p className="composer-cat">{category.name}</p>
            <div className="grid grid-cols-3 gap-2">
              {visible.map((type) => (
                <button
                  key={type}
                  type="button"
                  disabled={disabled}
                  onClick={() => onInsertBlock(type)}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(
                      DRAG_MIME,
                      JSON.stringify({ kind: 'block', type }),
                    );
                    event.dataTransfer.effectAllowed = 'copy';
                  }}
                  onDragEnd={onDragEnd}
                  data-testid={`tile-${type}`}
                  className="composer-tile"
                >
                  <span className="composer-tile-thumb"><Pictogram type={type} /></span>
                  <span className="composer-tile-label">{BLOCK_LABELS[type]}</span>
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {PRESETS.some((preset) => matches(preset.name)) && (
        <p className="composer-cat">Page presets</p>
      )}
      <div className="space-y-2">
        {PRESETS.filter((preset) => matches(preset.name)).map((preset) => (
          <button
            key={preset.key}
            type="button"
            disabled={disabled}
            onClick={() => onInsertPreset(preset)}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.setData(
                DRAG_MIME,
                JSON.stringify({ kind: 'preset', key: preset.key }),
              );
              event.dataTransfer.effectAllowed = 'copy';
            }}
            onDragEnd={onDragEnd}
            data-testid={`tile-preset-${preset.key}`}
            className="composer-preset"
          >
            <span className="block text-xs font-medium">{preset.name}</span>
            <span className="mt-0.5 block text-[11px] leading-4 opacity-60">{preset.description}</span>
          </button>
        ))}
      </div>
      <p className="composer-hint">
        Drag a block where you want it on the page — or click to insert after the selected section.
      </p>
    </div>
  );
}
