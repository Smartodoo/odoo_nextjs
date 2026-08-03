import { z } from 'zod';

/**
 * The theme token document — Zod twin of utils/theme_tokens.py.
 *
 * Python is STRICT on write; this side FAILS CLOSED on read: anything that
 * does not parse renders DEFAULT_THEME, never a broken page. Change one,
 * change the other. `.strict()` everywhere for the same reason the Python
 * side rejects unknown keys — silent divergence is the failure mode.
 */

const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const colorRef = z.enum(['o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5']);
const ccValue = z.union([colorRef, hex]).nullish();

export const FONTS = [
  'SYSTEM_FONTS', 'Roboto', 'Open Sans', 'Source Sans Pro', 'Raleway',
  'Noto Serif', 'Arvo', 'Inter Tight', 'Inter',
] as const;

const combination = z.object({
  bg: ccValue, text: ccValue, headings: ccValue, link: ccValue,
  btn_primary: ccValue, btn_secondary: ccValue,
}).strict();

const themeSchema = z.object({
  schema_version: z.literal(1),
  // Code points, matching Python's len(); the same counting lib/blocks.ts uses.
  palette_name: z.string().refine((value) => [...value].length <= 64, {
    message: 'palette_name is too long',
  }),
  colors: z.object({
    'o-color-1': hex, 'o-color-2': hex, 'o-color-3': hex,
    'o-color-4': hex, 'o-color-5': hex,
  }).strict(),
  combinations: z.object({
    cc1: combination, cc2: combination, cc3: combination,
    cc4: combination, cc5: combination,
  }).strict(),
  fonts: z.object({
    body: z.enum(FONTS), headings: z.enum(FONTS),
  }).strict(),
  layout: z.object({
    header: z.enum(['default', 'centered', 'minimal']),
    footer: z.enum(['descriptive', 'centered', 'minimal']),
    menu_cc: z.number().int().min(1).max(5),
    footer_cc: z.number().int().min(1).max(5),
  }).strict(),
  buttons: z.object({
    primary_style: z.enum(['fill', 'outline', 'flat']),
    secondary_style: z.enum(['fill', 'outline', 'flat']),
    radius: z.enum(['0', '0.25rem', '0.5rem', '2rem']),
  }).strict(),
}).strict();

export type ThemeTokens = z.infer<typeof themeSchema>;

export const DEFAULT_THEME: ThemeTokens = {
  schema_version: 1,
  palette_name: 'default-light-1',
  colors: {
    'o-color-1': '#7ED1ED', 'o-color-2': '#FDE5C1',
    'o-color-3': '#FFFBF6', 'o-color-4': '#FFFFFF',
    'o-color-5': '#384347',
  },
  combinations: {
    cc1: { bg: 'o-color-4' }, cc2: { bg: 'o-color-3' },
    cc3: { bg: 'o-color-2' }, cc4: { bg: 'o-color-1' },
    cc5: { bg: 'o-color-5' },
  },
  fonts: { body: 'Inter', headings: 'Inter Tight' },
  layout: { header: 'default', footer: 'descriptive', menu_cc: 1, footer_cc: 1 },
  buttons: { primary_style: 'fill', secondary_style: 'outline', radius: '0.5rem' },
};

export function parseTheme(document: unknown): ThemeTokens {
  const parsed = themeSchema.safeParse(document);
  // The failure branch clones — same aliasing fix as sanitize_published()'s
  // copy.deepcopy: a caller mutating the fallback must not poison the module
  // constant every later parse compares against.
  return parsed.success ? parsed.data : structuredClone(DEFAULT_THEME);
}

/** WCAG relative luminance for choosing dark-on-light vs light-on-dark. */
function luminance(hexColor: string): number {
  const value = parseInt(hexColor.slice(1), 16);
  const [r, g, b] = [value >> 16 & 255, value >> 8 & 255, value & 255]
    .map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const DARK_TEXT = '#111827';
const LIGHT_TEXT = '#FFFFFF';

function contrastRatio(first: string, second: string): number {
  const [lighter, darker] = [luminance(first), luminance(second)]
    .sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

const contrastText = (bg: string) =>
  contrastRatio(bg, DARK_TEXT) >= contrastRatio(bg, LIGHT_TEXT)
    ? DARK_TEXT
    : LIGHT_TEXT;

/** next/font variable names — must match lib/fonts.ts declarations. */
const FONT_VAR: Record<(typeof FONTS)[number], string> = {
  SYSTEM_FONTS: 'system-ui, sans-serif',
  Roboto: 'var(--font-roboto), sans-serif',
  'Open Sans': 'var(--font-open-sans), sans-serif',
  'Source Sans Pro': 'var(--font-source-sans), sans-serif',
  Raleway: 'var(--font-raleway), sans-serif',
  'Noto Serif': 'var(--font-noto-serif), serif',
  Arvo: 'var(--font-arvo), serif',
  'Inter Tight': 'var(--font-inter-tight), sans-serif',
  Inter: 'var(--font-inter), sans-serif',
};

/**
 * Flatten tokens into the CSS variable set the layout emits on <html> and
 * the editor preview reuses — the ONE shared derivation the spec requires.
 */
export function resolveCssVariables(theme: ThemeTokens): Record<string, string> {
  const resolve = (value: string | null | undefined): string | null =>
    value == null ? null : value.startsWith('#') ? value : theme.colors[value as keyof typeof theme.colors];

  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(theme.colors)) vars[`--${key}`] = value;

  for (const cc of ['cc1', 'cc2', 'cc3', 'cc4', 'cc5'] as const) {
    const combo = theme.combinations[cc];
    const bg = resolve(combo.bg) ?? theme.colors['o-color-4'];
    const derivedText = contrastText(bg);
    vars[`--o-${cc}-bg`] = bg;
    vars[`--o-${cc}-text`] = resolve(combo.text) ?? derivedText;
    vars[`--o-${cc}-headings`] = resolve(combo.headings) ?? derivedText;
    vars[`--o-${cc}-link`] = resolve(combo.link) ?? theme.colors['o-color-1'];
    vars[`--o-${cc}-btn-primary`] = resolve(combo.btn_primary) ?? theme.colors['o-color-1'];
    vars[`--o-${cc}-btn-secondary`] = resolve(combo.btn_secondary) ?? theme.colors['o-color-2'];
  }

  vars['--theme-font-body'] = FONT_VAR[theme.fonts.body];
  vars['--theme-font-headings'] = FONT_VAR[theme.fonts.headings];
  vars['--theme-radius'] = theme.buttons.radius;
  return vars;
}
