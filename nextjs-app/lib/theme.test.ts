import assert from 'node:assert/strict';
import test from 'node:test';

import {
  baseVars,
  DEFAULT_THEME,
  flattenTheme,
  parseTheme,
  themeCss,
  type ThemeTokens,
} from './theme';

const valid: ThemeTokens = structuredClone(DEFAULT_THEME);

test('a valid document parses to itself', () => {
  assert.deepEqual(parseTheme(valid), valid);
});

test('a NON-default document round-trips to ITSELF, not the default', () => {
  const custom = structuredClone(valid);
  custom.light.primary = 'oklch(0.55 0.22 20)';
  custom.preset_name = 'custom';
  const parsed = parseTheme(custom);
  assert.deepEqual(parsed, custom);
  assert.notDeepEqual(parsed, DEFAULT_THEME);
});

test('anything invalid fails CLOSED to the default theme', () => {
  // Read-side posture: a bad theme renders the default, never crashes a page.
  // Mirrors utils/theme_tokens.py (strict on write), so this branch is
  // unreachable in practice.
  for (const bad of [
    null,
    undefined,
    [],
    'theme',
    // v1 document — the whole reason for the reset migration.
    { schema_version: 1, palette_name: 'x', colors: {}, combinations: {} },
    { ...valid, schema_version: 1 },
    // a non-oklch colour (hex) must be rejected.
    { ...valid, light: { ...valid.light, primary: '#123456' } },
    // a colour outside the oklch grammar.
    { ...valid, light: { ...valid.light, primary: 'purple' } },
    // an unknown font family.
    { ...valid, fonts: { ...valid.fonts, sans: 'Papyrus' } },
    // radius that would break out of the <style> declaration.
    { ...valid, radius: '1rem; } body { display: none' },
    // shadow opacity out of range.
    { ...valid, shadow: { ...valid.shadow, opacity: '5' } },
    // schema_version true must not satisfy z.literal(2).
    { ...valid, schema_version: true },
    // a missing colour key.
    { ...valid, light: (() => { const l = { ...valid.light }; delete (l as Record<string, string>).ring; return l; })() },
    // preset_name over 64 code points.
    { ...valid, preset_name: 'x'.repeat(65) },
    // an unknown top-level key (strict()).
    { ...valid, evil: true },
  ]) {
    assert.deepEqual(parseTheme(bad), DEFAULT_THEME);
  }
});

test('preset_name length is counted in code points, matching Python', () => {
  const emoji = { ...valid, preset_name: '👍'.repeat(33) }; // 33 to Python, 66 UTF-16 units
  assert.deepEqual(parseTheme(emoji), emoji);
});

test('the fallback is a COPY of the default, never the module object', () => {
  const fallback = parseTheme(null);
  assert.notStrictEqual(fallback, DEFAULT_THEME);
  assert.deepEqual(fallback, DEFAULT_THEME);
});

test('themeCss emits :root (light) and .dark (dark colours)', () => {
  const css = themeCss(valid);
  assert.match(css, /:root\s*\{/);
  assert.match(css, /\.dark\s*\{/);
  // The light primary lands in :root; the dark background only in .dark.
  assert.ok(css.includes(`--primary: ${valid.light.primary}`));
  assert.ok(css.includes(`--background: ${valid.dark.background}`));
});

test('flattenTheme carries every colour token for the requested mode', () => {
  const light = flattenTheme(valid, 'light');
  const dark = flattenTheme(valid, 'dark');
  assert.equal(light['--background'], valid.light.background);
  assert.equal(dark['--background'], valid.dark.background);
  assert.equal(light['--primary'], valid.light.primary);
});

test('base vars carry radius, fonts, tracking and derived shadows', () => {
  const base = baseVars(valid);
  assert.equal(base['--radius'], valid.radius);
  assert.ok(base['--font-sans'].includes('--font-inter'));
  assert.ok(base['--font-serif'].includes('--font-source-serif-4'));
  assert.equal(base['--tracking-normal'], valid.letter_spacing);
});

test('shadows are derived by tweakcn\'s exact formula', () => {
  // modern-minimal ships this precomputed shadow-md; our port must reproduce
  // it byte-for-byte from the six parametric fields.
  const base = baseVars(valid);
  assert.equal(
    base['--shadow-md'],
    '0 1px 3px 0px hsl(0 0% 0% / 0.10), 0 2px 4px -1px hsl(0 0% 0% / 0.10)',
  );
  assert.equal(base['--shadow-2xs'], '0 1px 3px 0px hsl(0 0% 0% / 0.05)');
});

test('SYSTEM font slots resolve to a generic stack, not a webfont var', () => {
  const sys = structuredClone(valid);
  sys.fonts.sans = 'SYSTEM';
  const base = baseVars(sys);
  assert.ok(!base['--font-sans'].includes('var(--font-'));
  assert.ok(base['--font-sans'].includes('system-ui'));
});
