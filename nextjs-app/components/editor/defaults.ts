'use client';

import { isBlockType, type Block, type BlockType } from '@/lib/blocks';

/**
 * The editor's working model, plus the starter props "Add block" inserts.
 *
 * The starter props exist to satisfy `utils/blocks.py::validate_content` on the
 * FIRST save: every required field is filled and every optional one is either
 * omitted or set to a value the Python validator accepts. Odoo's `_object`
 * rejects unknown keys outright, so nothing here may invent a prop name — and
 * it tolerates missing OPTIONAL keys (they arrive as None), which is why the
 * defaults stay minimal instead of spelling out every field.
 *
 * This file is NOT a validator. It only decides what a freshly added block
 * looks like; whether a block is legal is Odoo's answer, surfaced as a 422.
 */

/**
 * The editor edits the WIRE shape, not a Zod-parsed one.
 *
 * `lib/blocks.ts` schemas are read-path parsers: their output type has every
 * transform already applied (an absent `subtitle` becomes `''`, an absent
 * `align` becomes `'center'`), so round-tripping author input through them
 * would rewrite content nobody touched and make every load look dirty. `props`
 * therefore stays an opaque JSON object that the props form reads and writes
 * key by key, and that Odoo validates.
 *
 * `type` is a plain string on purpose: a draft written by a NEWER server can
 * hold a type this build has not learned, and silently dropping it on load
 * would delete an editor's content. Such a block is shown as unsupported and
 * kept until a human removes it.
 */
export type EditorBlock = { id: string; type: string; props: Record<string, unknown> };

/** Human labels for the palette and the card headers. */
export const BLOCK_LABELS: Record<BlockType, string> = {
  hero: 'Hero',
  rich_text: 'Rich text',
  columns: 'Columns',
  image_text: 'Image + text',
  feature_grid: 'Feature grid',
  logo_strip: 'Logo strip',
  stats: 'Stats',
  testimonials: 'Testimonials',
  pricing_table: 'Pricing table',
  faq: 'FAQ',
  cta: 'Call to action',
  product_grid: 'Product grid',
  newsletter: 'Newsletter',
};

export function blockLabel(type: string): string {
  return isBlockType(type) ? BLOCK_LABELS[type] : type;
}

/**
 * A fresh block id.
 *
 * Odoo's charset rule is `id.replace('-','').replace('_','').isalnum()` with a
 * 40-char cap, so hex + one underscore is inside it. `crypto.randomUUID` needs
 * a secure context; the fallback keeps the editor usable when the dev server is
 * reached over plain http on a LAN address, where it is undefined.
 */
export function newBlockId(): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : Math.random().toString(16).slice(2).padEnd(12, '0');
  return `blk_${uuid.replace(/-/g, '').slice(0, 8)}`;
}

const STARTERS: Record<BlockType, () => Record<string, unknown>> = {
  hero: () => ({ title: 'New headline', subtitle: '', align: 'center' }),
  rich_text: () => ({ html: '<p>New paragraph.</p>' }),
  columns: () => ({
    columns: [
      { heading: 'First column', html: '<p>Column one.</p>' },
      { heading: 'Second column', html: '<p>Column two.</p>' },
    ],
  }),
  image_text: () => ({
    title: 'New section',
    html: '<p>Describe it here.</p>',
    side: 'left',
  }),
  feature_grid: () => ({
    title: 'Features',
    // One code point, so Python's len() sees 1 against the cap of 8 — a
    // multi-code-point emoji (a flag, a ZWJ family) would not fit.
    items: [{ icon: '✨', title: 'New feature', text: '' }],
  }),
  logo_strip: () => ({ title: 'As seen in', logos: [{ name: 'Acme' }] }),
  stats: () => ({ items: [{ value: '100%', label: 'New stat' }] }),
  testimonials: () => ({
    items: [{ quote: 'A short quote about the product.', author: 'Name', role: '' }],
  }),
  pricing_table: () => ({
    title: 'Plans',
    plans: [
      {
        name: 'Starter',
        // Marketing COPY, never arithmetic — the pricing oracle is Odoo.
        price: 'Free',
        period: 'forever',
        features: [],
        highlighted: false,
      },
    ],
  }),
  faq: () => ({
    title: 'Questions',
    items: [{ q: 'A question?', a: '<p>The answer.</p>' }],
  }),
  cta: () => ({
    title: 'Ready to start?',
    text: '',
    button: { label: 'Go to the shop', href: '/shop' },
  }),
  product_grid: () => ({ title: 'From the shop', limit: 8 }),
  newsletter: () => ({ title: 'Stay in the loop', text: '' }),
};

export function defaultProps(type: BlockType): Record<string, unknown> {
  return STARTERS[type]();
}

export function createBlock(type: BlockType): EditorBlock {
  return { id: newBlockId(), type, props: defaultProps(type) };
}

/** Read a string prop without trusting the JSON to hold one. */
function str(props: Record<string, unknown>, key: string): string {
  const value = props[key];
  return typeof value === 'string' ? value : '';
}

function firstOf(props: Record<string, unknown>, key: string, field: string): string {
  const list = props[key];
  if (!Array.isArray(list) || list.length === 0) return '';
  const head = list[0] as Record<string, unknown> | null;
  const value = head && typeof head === 'object' ? head[field] : undefined;
  const suffix = list.length > 1 ? ` +${list.length - 1} more` : '';
  return typeof value === 'string' ? `${plain(value)}${suffix}` : `${list.length} items`;
}

/**
 * Tags out of a summary line.
 *
 * Cosmetic only — the result is rendered as TEXT by JSX, which escapes it, so
 * this is not a sanitizer and nothing downstream may treat it as one.
 */
function plain(html: string): string {
  const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 70 ? `${text.slice(0, 70)}…` : text;
}

/** One line describing a block, so a collapsed card is still identifiable. */
export function summarize(block: EditorBlock): string {
  const props = block.props ?? {};
  switch (block.type) {
    case 'hero':
    case 'image_text':
    case 'cta':
      return str(props, 'title');
    case 'rich_text':
      return plain(str(props, 'html'));
    case 'columns':
      return firstOf(props, 'columns', 'heading');
    case 'feature_grid':
      return str(props, 'title') || firstOf(props, 'items', 'title');
    case 'logo_strip':
      return str(props, 'title') || firstOf(props, 'logos', 'name');
    case 'stats':
      return firstOf(props, 'items', 'label');
    case 'testimonials':
      return firstOf(props, 'items', 'author');
    case 'pricing_table':
      return str(props, 'title') || firstOf(props, 'plans', 'name');
    case 'faq':
      return str(props, 'title') || firstOf(props, 'items', 'q');
    case 'product_grid':
      return str(props, 'title') || `limit ${String(props.limit ?? 8)}`;
    case 'newsletter':
      return str(props, 'title');
    default:
      return '';
  }
}

/** Wire block → editor block, tolerating whatever the API actually sent. */
export function toEditorBlocks(blocks: Block[] | undefined): EditorBlock[] {
  return (blocks ?? []).map((block, index) => ({
    // `sanitize_published` normalises a missing id to '', and the write path
    // rejects an empty id — so mint one rather than fail the next save.
    id: block.id && typeof block.id === 'string' ? block.id : `blk_${index}${newBlockId().slice(4)}`,
    type: String(block.type ?? ''),
    props: (block.props ?? {}) as Record<string, unknown>,
  }));
}
