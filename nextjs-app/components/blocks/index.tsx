import type { ComponentType } from 'react';

import { parseBlock, type Block, type BlockProps, type BlockType } from '@/lib/blocks';
import Hero from './Hero';
import RichText from './RichText';
import Columns from './Columns';
import ImageText from './ImageText';
import FeatureGrid from './FeatureGrid';
import LogoStrip from './LogoStrip';
import Stats from './Stats';
import Testimonials from './Testimonials';
import PricingTable from './PricingTable';
import Faq from './Faq';
import Cta from './Cta';
import ProductGrid from './ProductGrid';
import Newsletter from './Newsletter';

export type { Block };

/**
 * The closed registry (locked decision D-4.1). Its keys are exactly the 13
 * types in `lib/blocks.ts` — the mapped type below makes a missing or extra
 * entry a compile error, so the registry cannot drift from the schemas.
 */
const REGISTRY: { [T in BlockType]: ComponentType<BlockProps<T>> } = {
  hero: Hero,
  rich_text: RichText,
  columns: Columns,
  image_text: ImageText,
  feature_grid: FeatureGrid,
  logo_strip: LogoStrip,
  stats: Stats,
  testimonials: Testimonials,
  pricing_table: PricingTable,
  faq: Faq,
  cta: Cta,
  product_grid: ProductGrid,
  newsletter: Newsletter,
};

/**
 * Render one block, FAIL CLOSED.
 *
 * An unknown `type`, or props that fail their Zod schema, render NOTHING —
 * never a crash and never unvalidated markup. Odoo may publish a block type
 * this build has not learned yet, a migrated row may hold a legacy prop
 * shape, and neither may take down the rest of a composed page.
 */
export function renderBlock(block: Block, key: number | string) {
  const parsed = parseBlock(block);
  if (!parsed) return null;
  // parseBlock guarantees props match type; TypeScript cannot carry that
  // correlation through a lookup, hence the single cast at the boundary.
  const Component = REGISTRY[parsed.type] as ComponentType<Record<string, unknown>>;
  return <Component key={key} {...(parsed.props as Record<string, unknown>)} />;
}

/**
 * Render a whole composition, keyed by block id when the API supplies one.
 *
 * The key is NAMESPACED because React coerces keys to strings: a block with
 * id '1' and an id-less block sitting at index 1 would otherwise share the
 * key '1', and React would reuse one's DOM for the other. `sanitize_published`
 * normalises a missing id to '', so mixed id/no-id compositions are reachable.
 */
export function renderBlocks(blocks: Block[], options?: { anchors?: boolean }) {
  if (!options?.anchors) {
    return blocks.map((block, index) =>
      renderBlock(block, block.id ? `id:${block.id}` : `at:${index}`),
    );
  }
  // Anchor mode — DRAFT previews only: the composer's live preview iframe
  // scrolls to `[data-block-id]` when a card is selected. A plain block-level
  // div is layout-neutral (full-bleed sections stay full-bleed), and the
  // public render skips it to keep the served DOM identical to before.
  return blocks.map((block, index) => {
    const rendered = renderBlock(block, block.id ? `id:${block.id}` : `at:${index}`);
    if (!rendered || !block.id) return rendered;
    return (
      <div key={`anchor:${block.id}`} data-block-id={block.id} data-block-type={block.type}>
        {rendered}
      </div>
    );
  });
}
