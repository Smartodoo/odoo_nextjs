'use client';

/**
 * The composer Theme tab.
 *
 * Preset gallery -> clicking COPIES the preset's tokens into the draft
 * (configurator semantics: provenance in palette_name, never a live link).
 * Customise panel edits the copy. Save = PUT draft (debounced like the page
 * editor); Publish = POST publish. Preview: the draft is rendered onto this
 * page's own swatch strip via resolveCssVariables - the same derivation the
 * public layout uses, which is what makes the preview honest.
 *
 * Authorization is NOT re-derived here — same contract as EditorShell: a 401
 * or 403 from any composer call becomes the denied screen.
 */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import {
  getComposerTheme, publishComposerTheme, putComposerTheme,
  type ThemePreset,
} from '@/lib/composer';
import { FONTS, resolveCssVariables, type ThemeTokens } from '@/lib/theme';

const COLOR_KEYS = ['o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5'] as const;

export default function ThemePanel() {
  const [draft, setDraft] = useState<ThemeTokens | null>(null);
  const [presets, setPresets] = useState<ThemePreset[]>([]);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState('');
  const [denied, setDenied] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getComposerTheme().then((data) => {
      setDraft(data.draft); setPresets(data.presets); setVersion(data.version);
    }).catch((error: unknown) => {
      // 401 = no session, 403 = signed in without the editor group. Both are
      // "you cannot edit this" and render the same dead end as EditorShell.
      if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
        setDenied(true);
        return;
      }
      setStatus('Failed to load the theme');
    });
  }, []);

  function update(next: ThemeTokens) {
    setDraft(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      try {
        await primeCsrf();
        await putComposerTheme(next);
        setStatus('Saved');
      } catch (error) {
        if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
          setDenied(true);
          return;
        }
        setStatus(error instanceof Error ? error.message : 'Save failed');
      }
    }, 600);
  }

  if (denied) {
    return (
      <main className="mx-auto w-full max-w-lg px-4 py-16" data-testid="editor-denied">
        <h1 className="text-xl font-semibold">Editor access required</h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
          Sign in with an editor account to edit the theme.
        </p>
        <Link
          href="/login"
          prefetch={false}
          className="mt-6 inline-block rounded-full bg-neutral-900 px-5 py-2.5 text-sm font-medium text-white dark:bg-neutral-100 dark:text-neutral-900"
          data-testid="editor-denied-login"
        >
          Sign in
        </Link>
      </main>
    );
  }

  if (!draft) return <p className="p-8 text-sm">Loading…</p>;
  const preview = resolveCssVariables(draft);

  return (
    <div className="mx-auto max-w-4xl p-6" data-testid="theme-panel">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Theme</h1>
        <div className="flex items-center gap-3 text-sm">
          <span data-testid="theme-status">{status}</span>
          <span className="opacity-60">v{version}</span>
          <button type="button" data-testid="theme-publish"
            className="rounded-full bg-black px-4 py-2 text-white"
            onClick={async () => {
              // A queued debounced save firing AFTER publish would flip the
              // status back to "Saved"; the explicit PUT below covers it.
              if (saveTimer.current) clearTimeout(saveTimer.current);
              try {
                await primeCsrf();
                await putComposerTheme(draft);
                const result = await publishComposerTheme();
                setVersion(result.version); setStatus('Published');
              } catch (error) {
                if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
                  setDenied(true);
                  return;
                }
                setStatus(error instanceof Error ? error.message : 'Publish failed');
              }
            }}>
            Publish
          </button>
        </div>
      </div>

      {/* Live swatch strip driven by the SAME derivation the site uses. */}
      <div className="mt-6 flex gap-2" data-testid="theme-preview" style={preview as React.CSSProperties}>
        {(['cc1', 'cc2', 'cc3', 'cc4', 'cc5'] as const).map((cc) => (
          <div key={cc} className="flex h-16 flex-1 items-center justify-center rounded text-xs"
            style={{ background: `var(--o-${cc}-bg)`, color: `var(--o-${cc}-text)` }}>
            {cc}
          </div>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Presets</h2>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="theme-presets">
        {presets.map((preset) => (
          <button key={preset.name} type="button" data-testid={`preset-${preset.name}`}
            className="rounded border border-black/10 p-2 text-left text-xs hover:border-black/40"
            onClick={() => update({
              // A preset is a PALETTE (colors, fonts, layout, buttons) —
              // it predates tokens v2, so parseTheme filled its typography
              // and spacing with defaults. Copying those would silently
              // reset the author's rhythm and type scale; keep theirs.
              ...structuredClone(preset.tokens),
              typography: draft.typography,
              spacing: draft.spacing,
            })}>
            <span className="mb-2 flex gap-1">
              {COLOR_KEYS.map((key) => (
                <span key={key} className="h-4 w-4 rounded-sm border border-black/10"
                  style={{ background: preset.tokens.colors[key] }} />
              ))}
            </span>
            {preset.name}
          </button>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Colors</h2>
      <div className="mt-3 flex gap-4">
        {COLOR_KEYS.map((key) => (
          <label key={key} className="text-xs">
            {key}
            <input type="color" value={draft.colors[key]} data-testid={`color-${key}`}
              className="mt-1 block h-9 w-14"
              onChange={(changed) => update({
                ...draft, colors: { ...draft.colors, [key]: changed.target.value.toUpperCase() } })} />
          </label>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Fonts</h2>
      <div className="mt-3 flex gap-6">
        {(['body', 'headings'] as const).map((slot) => (
          <label key={slot} className="text-sm">
            {slot}
            <select value={draft.fonts[slot]} data-testid={`font-${slot}`}
              className="mt-1 block rounded border px-2 py-1"
              onChange={(changed) => update({
                ...draft, fonts: { ...draft.fonts, [slot]: changed.target.value as ThemeTokens['fonts'][typeof slot] } })}>
              {FONTS.map((font) => <option key={font}>{font}</option>)}
            </select>
          </label>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Typography &amp; rhythm</h2>
      <div className="mt-3 flex gap-6 text-sm">
        <label>Type scale
          <select value={draft.typography.scale} data-testid="type-scale"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              typography: { ...draft.typography, scale: changed.target.value as ThemeTokens['typography']['scale'] } })}>
            {['editorial', 'compact', 'display'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Heading weight
          <select value={draft.typography.heading_weight} data-testid="heading-weight"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              typography: { ...draft.typography, heading_weight: changed.target.value as ThemeTokens['typography']['heading_weight'] } })}>
            {['medium', 'regular', 'semibold'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Section spacing
          <select value={draft.spacing.density} data-testid="spacing-density"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              spacing: { density: changed.target.value as ThemeTokens['spacing']['density'] } })}>
            {['editorial', 'compact', 'airy'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      </div>

      <h2 className="mt-8 font-medium">Layout</h2>
      <div className="mt-3 flex gap-6 text-sm">
        <label>Header
          <select value={draft.layout.header} data-testid="layout-header"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              layout: { ...draft.layout, header: changed.target.value as ThemeTokens['layout']['header'] } })}>
            {['default', 'centered', 'minimal'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Footer
          <select value={draft.layout.footer} data-testid="layout-footer"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              layout: { ...draft.layout, footer: changed.target.value as ThemeTokens['layout']['footer'] } })}>
            {['descriptive', 'centered', 'minimal'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      </div>

      <h2 className="mt-8 font-medium">Buttons</h2>
      <div className="mt-3 flex gap-6 text-sm">
        <label>Primary style
          <select value={draft.buttons.primary_style} data-testid="btn-primary-style"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              buttons: { ...draft.buttons, primary_style: changed.target.value as ThemeTokens['buttons']['primary_style'] } })}>
            {['fill', 'outline', 'flat'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Secondary style
          <select value={draft.buttons.secondary_style} data-testid="btn-secondary-style"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              buttons: { ...draft.buttons, secondary_style: changed.target.value as ThemeTokens['buttons']['secondary_style'] } })}>
            {['fill', 'outline', 'flat'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
        <label>Radius
          <select value={draft.buttons.radius} data-testid="btn-radius"
            className="mt-1 block rounded border px-2 py-1"
            onChange={(changed) => update({ ...draft,
              buttons: { ...draft.buttons, radius: changed.target.value as ThemeTokens['buttons']['radius'] } })}>
            {['0', '0.25rem', '0.5rem', '2rem'].map((option) => <option key={option}>{option}</option>)}
          </select>
        </label>
      </div>
    </div>
  );
}
