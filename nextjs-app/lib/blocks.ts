import { z } from 'zod';

/**
 * The closed, typed block library — the Zod TWIN of
 * `odoo-addon/website_api/utils/blocks.py`. That file is the source of truth
 * for every prop name, type, limit and default; this one mirrors its REGISTRY
 * field for field. The two are hand-kept in sync until Slice 5 generates both
 * from a single contract.
 *
 * Odoo is the enforcement point: `validate_content()` is what refuses bad
 * content on write. This side exists so a rogue, legacy or half-migrated
 * payload renders as NOTHING instead of crashing an ISR page — fail closed.
 *
 * Two deliberate differences from the Python, both because this is the READ
 * path (Odoo's `sanitize_published()` is lenient for the same reason):
 *
 *  - Unknown keys inside a prop object are IGNORED here, not rejected. Odoo
 *    rejects them on write; rejecting them again on read would blank a whole
 *    block the moment a newer server adds a prop an older frontend build has
 *    not learned yet.
 *  - The write-path-only rules (max 60 blocks, block-id charset, attachment
 *    existence) are not re-checked. They cannot be checked from here, and
 *    content that reaches this file already passed them in Odoo.
 */

// -- primitives (each mirrors one validator in utils/blocks.py) -------------

/**
 * Length the way PYTHON counts it.
 *
 * Python's `len()` counts code points; JavaScript's `.length` counts UTF-16
 * units, so '👍' is 1 character to Odoo and 2 to `z.string().max()`. Odoo is
 * the write-side authority, and a block that fails validation here does not
 * raise — it silently disappears from the rendered page. So a value Odoo
 * ACCEPTED must never be rejected here, or authored content vanishes with no
 * signal anywhere. `feature_grid.items[].icon` is the sharp edge: its cap is
 * 8 and its documented content is emoji, i.e. 2 UTF-16 units apiece.
 */
const bounded = (max: number) =>
  z.string().refine((value) => [...value].length <= max, {
    message: `Must be at most ${max} characters.`,
  });

/** Python `_string(max)` — required, non-empty. */
const text = (max: number) => bounded(max).refine((value) => value.length > 0, {
  message: 'Must not be empty.',
});

/** Python `_string(max, required=False)` — null/undefined/'' all mean ''. */
const optionalText = (max: number) =>
  bounded(max).nullish().transform((value) => value ?? '');

/**
 * Python `_html(max)` — `_clean_html(value or '')`, so absent means ''.
 * The string is HTML that Odoo ALREADY sanitized on write; nothing here
 * re-sanitizes it and nothing here may be fed unsanitized markup.
 *
 * DELIBERATELY not length-checked. `_clean_html` (blocks.py:32-38) measures
 * the RAW input and only then sanitizes, and `html_sanitize` GROWS a string
 * by escaping entities ('&' -> '&amp;', 1 char -> 5). A rich_text authored
 * just under the 50k cap can therefore be stored far above it, perfectly
 * legitimately. Re-checking the post-sanitization length here would reject
 * content Odoo accepted and silently delete the block from the page — the
 * same twin-divergence failure the code-point counting above exists to stop.
 * Size is a WRITE-side concern; this side validates shape.
 *
 * `max` is kept in the signature so each call site still documents the cap
 * Odoo enforces; it is recorded as the schema description rather than
 * dropped, so the number stays discoverable without being enforced here.
 */
const html = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => value ?? '')
    .describe(`html; Odoo caps the pre-sanitization input at ${max} chars`);

/** Python `_boolean` — absent means False. */
const flag = z.boolean().nullish().transform((value) => value ?? false);

/** Python `_int_range(lo, hi, default)`. Zod rejects booleans as numbers too. */
const intRange = (lo: number, hi: number, fallback: number) =>
  z.number().int().min(lo).max(hi).nullish().transform((value) => value ?? fallback);

const INT32_MAX = 2 ** 31 - 1;

/** Python `_int_range(1, 2**31 - 1, None)` — an optional record id. */
const optionalId = z
  .number()
  .int()
  .min(1)
  .max(INT32_MAX)
  .nullish()
  .transform((value) => value ?? null);

/**
 * Python `_href`. Site-relative ('/...') or absolute http(s) only.
 *
 * The negative lookahead is the load-bearing part: browsers read BOTH `//x`
 * and `/\x` as "same scheme, NEW HOST", so a naive "starts with /" test ships
 * an open redirect that looks site-relative. Odoo rejects the same two
 * prefixes explicitly (`value[:2] in ('//', '/\\')`).
 */
const HREF_RE = /^(?:\/(?![/\\])|https?:\/\/)/;
const href = z.string().min(1).max(500).regex(HREF_RE);

/**
 * Python `_object(shape, required=False)`: None, '' and {} all mean "absent".
 * Odoo normalises those to null on write, but a legacy row may still carry
 * the empty object, and an absent optional block should render as absent
 * rather than take the whole block down with it.
 */
function optionalObject<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => {
    if (value === null || value === undefined || value === '') return null;
    if (
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value as object).length === 0
    ) {
      return null;
    }
    return value;
  }, schema.nullable());
}

/** Python `_array(item, 0, max)` — a missing optional list means []. */
const optionalArray = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .nullish()
    .transform((value) => value ?? []);

const cta = z.object({ label: text(80), href });

/**
 * Python `_image`. A page can only ever embed an image Odoo serves: the
 * `/web/image/` prefix pin means no external host (no mixed content, no
 * exfil beacon), and the leading integer of the URL must BE the attachment
 * id it claims — otherwise media deletion clears one id while the page
 * renders another and a still-visible image gets swept.
 */
const IMAGE_PREFIX = '/web/image/';

function leadingInteger(value: string): number | null {
  const digits = /^\d+/.exec(value)?.[0];
  return digits ? Number(digits) : null;
}

const image = z
  .object({
    attachment_id: z.number().int().min(1).max(INT32_MAX),
    url: z.string().max(500).startsWith(IMAGE_PREFIX),
    alt: optionalText(200),
  })
  .refine(
    (value) => leadingInteger(value.url.slice(IMAGE_PREFIX.length)) === value.attachment_id,
    { message: 'Image URL must reference its attachment id.' },
  );

const optionalCta = optionalObject(cta);
const optionalImage = optionalObject(image);

// -- the registry ----------------------------------------------------------

export const BLOCK_SCHEMAS = {
  hero: z.object({
    kicker: optionalText(80),
    title: text(200),
    subtitle: optionalText(500),
    primary_cta: optionalCta,
    secondary_cta: optionalCta,
    image: optionalImage,
    align: z
      .enum(['center', 'left'])
      .nullish()
      .transform((value) => value ?? 'center'),
    // Layout variant (spec 2026-08-03) — the default is the pre-variant
    // rendering, mirroring Python `_enum`'s first-choice fallback.
    variant: z
      .enum(['standard', 'split', 'minimal'])
      .nullish()
      .transform((value) => value ?? 'standard'),
  }),
  rich_text: z.object({ html: html(50_000) }),
  columns: z.object({
    kicker: optionalText(80),
    columns: z
      .array(z.object({ heading: optionalText(120), html: html(10_000) }))
      .min(1)
      .max(4),
  }),
  image_text: z.object({
    kicker: optionalText(80),
    title: text(200),
    html: html(10_000),
    image: optionalImage,
    side: z
      .enum(['left', 'right'])
      .nullish()
      .transform((value) => value ?? 'left'),
  }),
  feature_grid: z.object({
    kicker: optionalText(80),
    title: optionalText(200),
    items: z
      .array(
        z.object({
          // An emoji, never markup — 8 chars is the Python cap too.
          icon: optionalText(8),
          title: text(120),
          text: optionalText(500),
        }),
      )
      .min(1)
      .max(12),
    variant: z
      .enum(['grid', 'rows'])
      .nullish()
      .transform((value) => value ?? 'grid'),
  }),
  logo_strip: z.object({
    title: optionalText(200),
    logos: z.array(z.object({ name: text(80), image: optionalImage })).min(1).max(12),
  }),
  stats: z.object({
    kicker: optionalText(80),
    items: z.array(z.object({ value: text(40), label: text(120) })).min(1).max(8),
  }),
  testimonials: z.object({
    kicker: optionalText(80),
    items: z
      .array(z.object({ quote: text(600), author: text(120), role: optionalText(120) }))
      .min(1)
      .max(6),
    variant: z
      .enum(['grid', 'spotlight'])
      .nullish()
      .transform((value) => value ?? 'grid'),
  }),
  pricing_table: z.object({
    kicker: optionalText(80),
    title: optionalText(200),
    plans: z
      .array(
        z.object({
          name: text(80),
          // `price` is marketing COPY (a string), never arithmetic: the
          // pricing oracle stays in Odoo, per the locked decision.
          price: text(40),
          period: optionalText(40),
          features: optionalArray(text(120), 12),
          cta: optionalCta,
          highlighted: flag,
        }),
      )
      .min(1)
      .max(4),
  }),
  faq: z.object({
    kicker: optionalText(80),
    title: optionalText(200),
    items: z.array(z.object({ q: text(300), a: html(5_000) })).min(1).max(20),
  }),
  cta: z.object({
    kicker: optionalText(80),
    title: text(200),
    text: optionalText(500),
    button: cta,
    variant: z
      .enum(['panel', 'band', 'split'])
      .nullish()
      .transform((value) => value ?? 'panel'),
  }),
  product_grid: z.object({
    kicker: optionalText(80),
    title: optionalText(200),
    limit: intRange(1, 12, 8),
    category_id: optionalId,
  }),
  newsletter: z.object({
    kicker: optionalText(80),
    title: optionalText(200),
    text: optionalText(500),
  }),
} as const;

export type BlockType = keyof typeof BLOCK_SCHEMAS;
export type BlockProps<T extends BlockType> = z.infer<(typeof BLOCK_SCHEMAS)[T]>;

/** One parsed block, correlated so `props` always matches `type`. */
export type ParsedBlock = {
  [T in BlockType]: { type: T; props: BlockProps<T> };
}[BlockType];

/** The wire shape: whatever the API hands us, before it has been proved. */
export type Block = { id?: string; type: string; props?: Record<string, unknown> };
export type PageContent = { schema_version: 1; blocks: Block[] };

export const BLOCK_TYPES = Object.keys(BLOCK_SCHEMAS) as BlockType[];

export function isBlockType(type: string): type is BlockType {
  return Object.prototype.hasOwnProperty.call(BLOCK_SCHEMAS, type);
}

/** Parse one block's props. `null` means "do not render this block". */
export function parseBlock(block: Block): ParsedBlock | null {
  if (!block || typeof block.type !== 'string' || !isBlockType(block.type)) return null;
  const result = BLOCK_SCHEMAS[block.type].safeParse(block.props ?? {});
  if (!result.success) return null;
  // The cast re-ties `props` to `type`: TypeScript loses the correlation
  // through the indexed access above, but `BLOCK_SCHEMAS[type]` is by
  // construction the schema for `type`.
  return { type: block.type, props: result.data } as ParsedBlock;
}
