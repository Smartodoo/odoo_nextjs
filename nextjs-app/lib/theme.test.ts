import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_THEME,
  parseTheme,
  resolveCssVariables,
  type ThemeTokens,
} from './theme';

const valid: ThemeTokens = structuredClone(DEFAULT_THEME);

test('a valid document parses to itself', () => {
  assert.deepEqual(parseTheme(valid), valid);
});

test('a NON-default document round-trips to ITSELF, not the default', () => {
  // Distinguishes "returned my document" from "fell back": every field the
  // assertion touches differs from DEFAULT_THEME.
  const custom = structuredClone(valid);
  custom.colors['o-color-1'] = '#123456';
  custom.palette_name = 'custom';
  const parsed = parseTheme(custom);
  assert.deepEqual(parsed, custom);
  assert.notDeepEqual(parsed, DEFAULT_THEME);
});

test('anything invalid fails CLOSED to the default theme', () => {
  // The read-side posture: a bad theme must render the default, never
  // crash a page or half-apply. Mirrors utils/theme_tokens.py, which is
  // strict on write so this branch is unreachable in practice.
  for (const bad of [
    null,
    undefined,
    [],
    'theme',
    { ...valid, colors: { ...valid.colors, 'o-color-1': 'purple' } },
    { ...valid, fonts: { body: 'Papyrus', headings: 'Inter' } },
    { ...valid, layout: { ...valid.layout, header: 'hamburger' } },
    { ...valid, buttons: { ...valid.buttons, radius: '3px' } },
    // Twin parity with the Python validator's bool-as-int rejection:
    // JSON true must not satisfy z.literal(1) / z.number().int().
    { ...valid, schema_version: true },
    { ...valid, layout: { ...valid.layout, menu_cc: true } },
    // Python caps palette_name at 64 chars.
    { ...valid, palette_name: 'x'.repeat(65) },
  ]) {
    assert.deepEqual(parseTheme(bad), DEFAULT_THEME);
  }
});

test('palette_name length is counted in code points, matching Python', () => {
  const emoji = { ...valid, palette_name: '👍'.repeat(33) }; // 33 to Python, 66 UTF-16 units
  assert.deepEqual(parseTheme(emoji), emoji);
});

test('the fallback is a COPY of the default, never the module object', () => {
  // Twin of sanitize_published() returning copy.deepcopy(DEFAULT_THEME):
  // a caller mutating its parse result must not poison every later parse.
  const fallback = parseTheme(null);
  assert.notStrictEqual(fallback, DEFAULT_THEME);
  assert.deepEqual(fallback, DEFAULT_THEME);
});

test('css variables carry the palette and resolve references', () => {
  const vars = resolveCssVariables(valid);
  assert.equal(vars['--o-color-1'], valid.colors['o-color-1']);
  // cc4's bg is the reference 'o-color-1' — resolved to the hex, because
  // CSS cannot chase our token indirection.
  assert.equal(vars['--o-cc4-bg'], valid.colors['o-color-1']);
});

test('omitted combination text derives by contrast', () => {
  const dark = structuredClone(valid);
  dark.colors['o-color-4'] = '#111111'; // cc1 bg -> near-black
  const darkVars = resolveCssVariables(dark);
  assert.equal(darkVars['--o-cc1-text'], '#FFFFFF');

  const light = structuredClone(valid);
  light.colors['o-color-4'] = '#FAFAFA';
  const lightVars = resolveCssVariables(light);
  assert.equal(lightVars['--o-cc1-text'], '#111827');
});

test('medium preset colours choose the higher-contrast text', () => {
  // The old luminance > 0.4 cutoff chose white for both: 2.47:1 on
  // #D2996C and 3.26:1 on #629A7C. Dark text is 7.19:1 and 5.43:1.
  for (const background of ['#D2996C', '#629A7C']) {
    const theme = structuredClone(valid);
    theme.colors['o-color-4'] = background;
    assert.equal(resolveCssVariables(theme)['--o-cc1-text'], '#111827');
  }
});

test('font and button tokens are emitted', () => {
  const vars = resolveCssVariables(valid);
  assert.equal(vars['--theme-radius'], valid.buttons.radius);
  assert.ok(vars['--theme-font-body'].includes('--font-inter'));
  assert.ok(vars['--theme-font-headings'].includes('--font-inter-tight'));
});
