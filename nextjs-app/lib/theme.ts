import { z } from 'zod';

/**
 * The theme token document (v2) — Zod twin of utils/theme_tokens.py.
 *
 * shadcn/ui vocabulary sourced from tweakcn: 32 colour tokens as a light AND a
 * dark oklch palette, a radius, three font families, tweakcn's six parametric
 * shadow fields, letter-spacing and spacing. Python is STRICT on write; this
 * side FAILS CLOSED on read — anything that does not parse renders
 * DEFAULT_THEME, never a broken page. Change one, change the other.
 */

const oklch = z.string().regex(/^oklch\(\s*[0-9.]+(?:\s+[0-9.]+){0,2}(?:\s*\/\s*[0-9.]+%?)?\s*\)$/);
const length = z.string().regex(/^(?:[0-9]*\.?[0-9]+(?:rem|px|em)?|0)$/);
const signedLength = z.string().regex(/^-?(?:[0-9]*\.?[0-9]+(?:rem|px|em)?|0)$/);
const shadowColor = z.string().regex(/^(?:(?:hsl|oklch|rgb)a?\([^()]*\)|#[0-9A-Fa-f]{3,8})$/);

/** next/font-registered families + SYSTEM. Lockstep with theme_tokens.py FONTS
 *  and lib/fonts.ts. */
export const FONTS = [
  'SYSTEM', 'DM Sans', 'Fira Code', 'Geist', 'Geist Mono', 'Georgia',
  'IBM Plex Mono', 'Inter', 'JetBrains Mono', 'Libre Baskerville', 'Lora',
  'Menlo', 'Merriweather', 'Montserrat', 'Open Sans', 'Outfit', 'Oxanium',
  'Playfair Display', 'Plus Jakarta Sans', 'Poppins', 'Quicksand', 'Roboto',
  'Roboto Mono', 'Source Code Pro', 'Source Serif 4', 'Space Mono',
  'Ubuntu Mono',
] as const;

export const COLOR_KEYS = [
  'background', 'foreground', 'card', 'card-foreground', 'popover',
  'popover-foreground', 'primary', 'primary-foreground', 'secondary',
  'secondary-foreground', 'muted', 'muted-foreground', 'accent',
  'accent-foreground', 'destructive', 'destructive-foreground', 'border',
  'input', 'ring', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5',
  'sidebar', 'sidebar-foreground', 'sidebar-primary',
  'sidebar-primary-foreground', 'sidebar-accent', 'sidebar-accent-foreground',
  'sidebar-border', 'sidebar-ring',
] as const;

const palette = z.object(
  Object.fromEntries(COLOR_KEYS.map((k) => [k, oklch])) as Record<(typeof COLOR_KEYS)[number], typeof oklch>,
).strict();

const themeSchema = z.object({
  schema_version: z.literal(2),
  // Code points, matching Python's len().
  preset_name: z.string().refine((v) => [...v].length <= 64, { message: 'preset_name is too long' }),
  radius: length,
  fonts: z.object({
    sans: z.enum(FONTS), serif: z.enum(FONTS), mono: z.enum(FONTS),
  }).strict(),
  letter_spacing: signedLength,
  spacing: length,
  shadow: z.object({
    color: shadowColor,
    opacity: z.string().refine((v) => { const n = Number(v); return v.trim() !== '' && n >= 0 && n <= 1; },
      { message: 'opacity must be 0..1' }),
    blur: length, spread: signedLength, offset_x: signedLength, offset_y: signedLength,
  }).strict(),
  light: palette,
  dark: palette,
}).strict();

export type ThemeTokens = z.infer<typeof themeSchema>;
export type ThemeMode = 'light' | 'dark';

export const DEFAULT_THEME: ThemeTokens = JSON.parse(String.raw`
{
  "schema_version": 2,
  "preset_name": "modern-minimal",
  "radius": "0.375rem",
  "fonts": {"sans": "Inter", "serif": "Source Serif 4", "mono": "JetBrains Mono"},
  "letter_spacing": "0em",
  "spacing": "0.25rem",
  "shadow": {"color": "hsl(0 0% 0%)", "opacity": "0.1", "blur": "3px",
             "spread": "0px", "offset_x": "0", "offset_y": "1px"},
  "light": {
    "background": "oklch(1.00 0 0)", "foreground": "oklch(0.32 0 0)",
    "card": "oklch(1.00 0 0)", "card-foreground": "oklch(0.32 0 0)",
    "popover": "oklch(1.00 0 0)", "popover-foreground": "oklch(0.32 0 0)",
    "primary": "oklch(0.62 0.19 259.81)", "primary-foreground": "oklch(1.00 0 0)",
    "secondary": "oklch(0.97 0.00 264.54)", "secondary-foreground": "oklch(0.45 0.03 256.80)",
    "muted": "oklch(0.98 0.00 247.84)", "muted-foreground": "oklch(0.55 0.02 264.36)",
    "accent": "oklch(0.95 0.03 236.82)", "accent-foreground": "oklch(0.38 0.14 265.52)",
    "destructive": "oklch(0.64 0.21 25.33)", "destructive-foreground": "oklch(1.00 0 0)",
    "border": "oklch(0.93 0.01 264.53)", "input": "oklch(0.93 0.01 264.53)",
    "ring": "oklch(0.62 0.19 259.81)",
    "chart-1": "oklch(0.62 0.19 259.81)", "chart-2": "oklch(0.55 0.22 262.88)",
    "chart-3": "oklch(0.49 0.22 264.38)", "chart-4": "oklch(0.42 0.18 265.64)",
    "chart-5": "oklch(0.38 0.14 265.52)",
    "sidebar": "oklch(0.98 0.00 247.84)", "sidebar-foreground": "oklch(0.32 0 0)",
    "sidebar-primary": "oklch(0.62 0.19 259.81)", "sidebar-primary-foreground": "oklch(1.00 0 0)",
    "sidebar-accent": "oklch(0.95 0.03 236.82)", "sidebar-accent-foreground": "oklch(0.38 0.14 265.52)",
    "sidebar-border": "oklch(0.93 0.01 264.53)", "sidebar-ring": "oklch(0.62 0.19 259.81)"
  },
  "dark": {
    "background": "oklch(0.20 0 0)", "foreground": "oklch(0.92 0 0)",
    "card": "oklch(0.27 0 0)", "card-foreground": "oklch(0.92 0 0)",
    "popover": "oklch(0.27 0 0)", "popover-foreground": "oklch(0.92 0 0)",
    "primary": "oklch(0.62 0.19 259.81)", "primary-foreground": "oklch(1.00 0 0)",
    "secondary": "oklch(0.27 0 0)", "secondary-foreground": "oklch(0.92 0 0)",
    "muted": "oklch(0.27 0 0)", "muted-foreground": "oklch(0.72 0 0)",
    "accent": "oklch(0.38 0.14 265.52)", "accent-foreground": "oklch(0.88 0.06 254.13)",
    "destructive": "oklch(0.64 0.21 25.33)", "destructive-foreground": "oklch(1.00 0 0)",
    "border": "oklch(0.37 0 0)", "input": "oklch(0.37 0 0)",
    "ring": "oklch(0.62 0.19 259.81)",
    "chart-1": "oklch(0.71 0.14 254.62)", "chart-2": "oklch(0.62 0.19 259.81)",
    "chart-3": "oklch(0.55 0.22 262.88)", "chart-4": "oklch(0.49 0.22 264.38)",
    "chart-5": "oklch(0.42 0.18 265.64)",
    "sidebar": "oklch(0.20 0 0)", "sidebar-foreground": "oklch(0.92 0 0)",
    "sidebar-primary": "oklch(0.62 0.19 259.81)", "sidebar-primary-foreground": "oklch(1.00 0 0)",
    "sidebar-accent": "oklch(0.38 0.14 265.52)", "sidebar-accent-foreground": "oklch(0.88 0.06 254.13)",
    "sidebar-border": "oklch(0.37 0 0)", "sidebar-ring": "oklch(0.62 0.19 259.81)"
  }
}
`);

export function parseTheme(document: unknown): ThemeTokens {
  const parsed = themeSchema.safeParse(document);
  return parsed.success ? parsed.data : structuredClone(DEFAULT_THEME);
}

/* ------------------------------------------------------------------------- *
 * CSS-variable derivation. The layout emits :root{base+light} + .dark{dark};
 * the editor preview reuses flattenTheme() for a single mode — the ONE shared
 * derivation, same contract as the old resolveCssVariables().
 * ------------------------------------------------------------------------- */

/** family name -> the CSS value for its --font-* var (webfont var + generic,
 *  or a literal system stack). SYSTEM is resolved per slot in fontStack(). */
const FONT_STACK: Record<string, string> = {
  'DM Sans': 'var(--font-dm-sans), sans-serif',
  Geist: 'var(--font-geist), sans-serif',
  Inter: 'var(--font-inter), sans-serif',
  Montserrat: 'var(--font-montserrat), sans-serif',
  'Open Sans': 'var(--font-open-sans), sans-serif',
  Outfit: 'var(--font-outfit), sans-serif',
  Oxanium: 'var(--font-oxanium), sans-serif',
  'Plus Jakarta Sans': 'var(--font-plus-jakarta-sans), sans-serif',
  Poppins: 'var(--font-poppins), sans-serif',
  Quicksand: 'var(--font-quicksand), sans-serif',
  Roboto: 'var(--font-roboto), sans-serif',
  Georgia: 'Georgia, serif',
  'Libre Baskerville': 'var(--font-libre-baskerville), serif',
  Lora: 'var(--font-lora), serif',
  Merriweather: 'var(--font-merriweather), serif',
  'Playfair Display': 'var(--font-playfair-display), serif',
  'Source Serif 4': 'var(--font-source-serif-4), serif',
  'Fira Code': 'var(--font-fira-code), monospace',
  'Geist Mono': 'var(--font-geist-mono), monospace',
  'IBM Plex Mono': 'var(--font-ibm-plex-mono), monospace',
  'JetBrains Mono': 'var(--font-jetbrains-mono), monospace',
  Menlo: 'Menlo, monospace',
  'Roboto Mono': 'var(--font-roboto-mono), monospace',
  'Source Code Pro': 'var(--font-source-code-pro), monospace',
  'Space Mono': 'var(--font-space-mono), monospace',
  'Ubuntu Mono': 'var(--font-ubuntu-mono), monospace',
};
const SYSTEM_STACK: Record<'sans' | 'serif' | 'mono', string> = {
  sans: 'ui-sans-serif, system-ui, sans-serif',
  serif: 'ui-serif, Georgia, serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, monospace',
};
const fontStack = (family: string, slot: 'sans' | 'serif' | 'mono') =>
  family === 'SYSTEM' ? SYSTEM_STACK[slot] : (FONT_STACK[family] ?? SYSTEM_STACK[slot]);

const hslInner = (color: string): string => {
  const m = /^hsl\(([^)]*)\)$/i.exec(color.trim());
  return m ? m[1].trim() : color.trim();
};

/** tweakcn's getShadowMap, ported verbatim — the eight shadow levels derived
 *  from the six parametric fields. */
function shadowVars(theme: ThemeTokens): Record<string, string> {
  const s = theme.shadow;
  const inner = hslInner(s.color);
  const opacity = Number(s.opacity);
  const col = (m: number) => `hsl(${inner} / ${(opacity * m).toFixed(2)})`;
  const { blur, spread, offset_x: x, offset_y: y } = s;
  const spread2 = `${(parseFloat(spread.replace('px', '')) || 0) - 1}px`;
  const layer1 = (m: number) => `${x} ${y} ${blur} ${spread} ${col(m)}`;
  const layer2 = (oy: string, ob: string) => `${x} ${oy} ${ob} ${spread2} ${col(1.0)}`;
  return {
    '--shadow-2xs': layer1(0.5),
    '--shadow-xs': layer1(0.5),
    '--shadow-sm': `${layer1(1.0)}, ${layer2('1px', '2px')}`,
    '--shadow': `${layer1(1.0)}, ${layer2('1px', '2px')}`,
    '--shadow-md': `${layer1(1.0)}, ${layer2('2px', '4px')}`,
    '--shadow-lg': `${layer1(1.0)}, ${layer2('4px', '6px')}`,
    '--shadow-xl': `${layer1(1.0)}, ${layer2('8px', '10px')}`,
    '--shadow-2xl': layer1(2.5),
  };
}

/** Mode-independent vars: radius, fonts, tracking, spacing, shadows. */
export function baseVars(theme: ThemeTokens): Record<string, string> {
  return {
    '--radius': theme.radius,
    '--font-sans': fontStack(theme.fonts.sans, 'sans'),
    '--font-serif': fontStack(theme.fonts.serif, 'serif'),
    '--font-mono': fontStack(theme.fonts.mono, 'mono'),
    '--letter-spacing': theme.letter_spacing,
    '--spacing': theme.spacing,
    '--tracking-normal': theme.letter_spacing,
    '--tracking-tighter': 'calc(var(--tracking-normal) - 0.05em)',
    '--tracking-tight': 'calc(var(--tracking-normal) - 0.025em)',
    '--tracking-wide': 'calc(var(--tracking-normal) + 0.025em)',
    '--tracking-wider': 'calc(var(--tracking-normal) + 0.05em)',
    '--tracking-widest': 'calc(var(--tracking-normal) + 0.1em)',
    ...shadowVars(theme),
  };
}

const colorVars = (p: ThemeTokens['light']): Record<string, string> =>
  Object.fromEntries(COLOR_KEYS.map((k) => [`--${k}`, p[k]]));

/** One flat map for a single mode — the composer preview + SSR inline fallback. */
export function flattenTheme(theme: ThemeTokens, mode: ThemeMode = 'light'): Record<string, string> {
  return { ...baseVars(theme), ...colorVars(theme[mode]) };
}

/** The <style> body: :root carries base + light; .dark overrides the colours.
 *  Values are all validated (oklch / length / enum) so there is no injection
 *  surface, but we still emit a plain declaration list. */
export function themeCss(theme: ThemeTokens): string {
  const decl = (o: Record<string, string>) =>
    Object.entries(o).map(([k, v]) => `${k}: ${v};`).join(' ');
  return `:root { ${decl({ ...baseVars(theme), ...colorVars(theme.light) })} }\n`
    + `.dark { ${decl(colorVars(theme.dark))} }`;
}
