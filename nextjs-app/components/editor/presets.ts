'use client';

import type { BlockType } from '@/lib/blocks';

/**
 * Section presets (spec 2026-08-03): curated, pre-filled block sequences the
 * composer inserts in one click, so an author starts from a designed page
 * instead of a blank canvas.
 *
 * Presets are FRONTEND data only. Odoo's `validate_content` stays the sole
 * authority: every insert still round-trips through the normal save, and the
 * composer e2e saves an inserted preset so drift from the server contract
 * fails the suite instead of an author.
 *
 * Two hard rules for every preset block:
 *  - No `image` props. `_image` verifies the attachment exists in THIS
 *    database's media library, so any hard-coded id would 422 on save.
 *    Authors attach media after inserting.
 *  - Only props the Python registry accepts, within its caps. A preset is
 *    ordinary draft JSON, not a schema of its own.
 *
 * Ids are minted at INSERT time (`newBlockId()` in EditorShell), never here —
 * inserting the same preset twice must not collide.
 */

export type PresetBlock = { type: BlockType; props: Record<string, unknown> };

export type Preset = {
  key: string;
  name: string;
  description: string;
  blocks: PresetBlock[];
};

export const PRESETS: Preset[] = [
  {
    key: 'product-launch',
    name: 'Product launch',
    description: 'Hero, proof numbers, feature rows and a closing band.',
    blocks: [
      {
        type: 'hero',
        props: {
          kicker: 'Now available',
          title: 'Introduce the product in one confident sentence',
          subtitle:
            'One supporting line that says who this is for and why it matters — keep it under two clauses.',
          primary_cta: { label: 'Browse the shop', href: '/shop' },
          secondary_cta: { label: 'Read the story', href: '/blog' },
          align: 'left',
          variant: 'standard',
        },
      },
      {
        type: 'stats',
        props: {
          kicker: 'Why it matters',
          items: [
            { value: '10×', label: 'Faster than the old way' },
            { value: '99.9%', label: 'Uptime you can point at' },
            { value: '2 min', label: 'From idea to live page' },
          ],
        },
      },
      {
        type: 'feature_grid',
        props: {
          kicker: 'Capabilities',
          title: 'Everything the launch needs',
          variant: 'rows',
          items: [
            { icon: '⚡', title: 'Fast by default', text: 'Pages are prerendered and served from cache — no waiting on a backend.' },
            { icon: '🎨', title: 'On brand everywhere', text: 'Colour, type and spacing come from one theme, applied to every section.' },
            { icon: '🔒', title: 'One source of truth', text: 'Prices, stock and orders always come from the ERP, never a copy.' },
          ],
        },
      },
      {
        type: 'cta',
        props: {
          title: 'Ready when you are',
          text: 'Start with the catalog — everything else follows.',
          button: { label: 'Go to the shop', href: '/shop' },
          variant: 'band',
        },
      },
    ],
  },
  {
    key: 'saas-landing',
    name: 'SaaS landing',
    description: 'Hero, feature grid, pricing, FAQ and a call to action.',
    blocks: [
      {
        type: 'hero',
        props: {
          kicker: 'The platform',
          title: 'A headline that names the outcome, not the tool',
          subtitle: 'Explain the promise in one sentence a customer would actually say out loud.',
          primary_cta: { label: 'Get started', href: '/shop' },
          align: 'center',
          variant: 'standard',
        },
      },
      {
        type: 'feature_grid',
        props: {
          title: 'What you get',
          variant: 'grid',
          items: [
            { icon: '🧭', title: 'Guided setup', text: 'From zero to a live storefront without touching a config file.' },
            { icon: '📈', title: 'Built-in analytics', text: 'See what sells and what stalls, straight from the ledger.' },
            { icon: '🧩', title: 'Composable pages', text: 'Thirteen typed blocks, endless layouts, no broken markup.' },
            { icon: '🌍', title: 'Fast everywhere', text: 'Cached pages served close to the visitor, refreshed on publish.' },
            { icon: '🛡️', title: 'Safe by design', text: 'Access rules enforced once, at the source, not per page.' },
            { icon: '🤝', title: 'Human support', text: 'A real person answers, with the context already in front of them.' },
          ],
        },
      },
      {
        type: 'pricing_table',
        props: {
          title: 'Simple pricing',
          plans: [
            {
              name: 'Starter',
              price: 'Free',
              period: 'forever',
              features: ['One site', 'All 13 blocks', 'Community support'],
              highlighted: false,
            },
            {
              name: 'Business',
              price: '$49',
              period: 'per month',
              features: ['Unlimited pages', 'Custom theme', 'Priority support'],
              cta: { label: 'Choose Business', href: '/shop' },
              highlighted: true,
            },
          ],
        },
      },
      {
        type: 'faq',
        props: {
          title: 'Common questions',
          items: [
            { q: 'Can I change the design later?', a: '<p>Yes — themes are separate from content, so a redesign never touches your pages.</p>' },
            { q: 'Where does my data live?', a: '<p>In your ERP. The site reads from it and never keeps a second copy.</p>' },
            { q: 'How fast can I launch?', a: '<p>A first page can be live in minutes; presets give you a designed start.</p>' },
          ],
        },
      },
      {
        type: 'cta',
        props: {
          title: 'Start free today',
          button: { label: 'Create your site', href: '/shop' },
          variant: 'panel',
        },
      },
    ],
  },
  {
    key: 'story',
    name: 'Story',
    description: 'A quiet editorial page: minimal hero, prose, one big quote.',
    blocks: [
      {
        type: 'hero',
        props: {
          kicker: 'About us',
          title: 'Say the one thing you want remembered',
          align: 'center',
          variant: 'minimal',
        },
      },
      {
        type: 'rich_text',
        props: {
          html: '<p>Start with why the company exists — the problem you refused to accept. Two or three short paragraphs beat one long one.</p><p>Close with where you are today, in plain numbers a reader can check.</p>',
        },
      },
      {
        type: 'testimonials',
        props: {
          variant: 'spotlight',
          items: [
            {
              quote: 'They did what they said they would, on the day they said they would do it.',
              author: 'A real customer',
              role: 'Title, Company',
            },
          ],
        },
      },
      {
        type: 'newsletter',
        props: {
          title: 'Follow the story',
          text: 'One email a month, no noise.',
        },
      },
    ],
  },
];
