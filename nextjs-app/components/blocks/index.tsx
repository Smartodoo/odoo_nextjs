import type { ComponentType } from 'react';
import Hero from './Hero';
import RichText from './RichText';
import Columns from './Columns';

export type Block = { type: string; props?: Record<string, unknown> };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const REGISTRY: Record<string, ComponentType<any>> = {
  hero: Hero,
  rich_text: RichText,
  columns: Columns,
};

/**
 * Render one block. Unknown types render nothing on purpose: Odoo may publish a
 * block type this frontend build does not know yet, and that must not crash the
 * page.
 */
export function renderBlock(block: Block, key: number) {
  const Component = REGISTRY[block.type];
  if (!Component) return null;
  return <Component key={key} {...(block.props ?? {})} />;
}
