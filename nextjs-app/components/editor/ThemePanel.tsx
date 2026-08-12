'use client';

/**
 * The standalone composer Theme page (/editor/theme).
 *
 * Preset gallery -> clicking COPIES the preset's full light+dark palette into
 * the draft. The customise controls edit that copy: the primary/accent colours,
 * the three fonts and the radius. The live preview renders the draft with
 * flattenTheme() in either mode — the SAME derivation the public layout uses,
 * which is what makes the preview honest. Save = PUT (debounced); Publish =
 * POST publish.
 *
 * Authorization is NOT re-derived here — a 401/403 from any composer call
 * becomes the denied screen, same contract as EditorShell.
 */

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import {
  getComposerTheme, publishComposerTheme, putComposerTheme,
  type ThemePreset,
} from '@/lib/composer';
import { FONTS, flattenTheme, type ThemeMode, type ThemeTokens } from '@/lib/theme';

// Swatches shown in the preview + on preset tiles.
const PREVIEW_KEYS = ['background', 'card', 'primary', 'secondary', 'accent', 'muted', 'border'] as const;

function shared(draft: ThemeTokens, key: 'primary' | 'accent', value: string): ThemeTokens {
  // Apply to both palettes. primary drags ring/sidebar-primary that echo it.
  const extra = key === 'primary'
    ? { ring: value, 'sidebar-primary': value, 'sidebar-ring': value }
    : {};
  return {
    ...draft,
    light: { ...draft.light, [key]: value, ...extra },
    dark: { ...draft.dark, [key]: value, ...extra },
  };
}

export default function ThemePanel() {
  const [draft, setDraft] = useState<ThemeTokens | null>(null);
  const [presets, setPresets] = useState<ThemePreset[]>([]);
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState('');
  const [denied, setDenied] = useState(false);
  const [mode, setMode] = useState<ThemeMode>('light');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getComposerTheme().then((data) => {
      setDraft(data.draft); setPresets(data.presets); setVersion(data.version);
    }).catch((error: unknown) => {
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
        <p className="mt-2 text-sm text-muted-foreground">
          Sign in with an editor account to edit the theme.
        </p>
        <Link href="/login" prefetch={false}
          className="btn-theme-primary mt-6 inline-block px-5 py-2.5 text-sm font-medium"
          data-testid="editor-denied-login">
          Sign in
        </Link>
      </main>
    );
  }

  if (!draft) return <p className="p-8 text-sm">Loading…</p>;
  const preview = flattenTheme(draft, mode) as React.CSSProperties;

  return (
    <div className="mx-auto max-w-4xl p-6" data-testid="theme-panel">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Theme</h1>
        <div className="flex items-center gap-3 text-sm">
          <span data-testid="theme-status">{status}</span>
          <span className="opacity-60">v{version}</span>
          <button type="button" data-testid="theme-publish"
            className="btn-theme-primary px-4 py-2"
            onClick={async () => {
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

      {/* Live preview driven by the SAME derivation the site uses. */}
      <div className="mt-6 flex items-center gap-2">
        {(['light', 'dark'] as const).map((m) => (
          <button key={m} type="button" data-testid={`preview-mode-${m}`} data-on={mode === m}
            className={`rounded-full border px-3 py-1 text-xs ${mode === m ? 'bg-foreground text-background' : ''}`}
            onClick={() => setMode(m)}>
            {m}
          </button>
        ))}
      </div>
      <div className="mt-3 rounded-xl border border-hairline p-4" data-testid="theme-preview"
        style={{ ...preview, background: 'var(--background)', color: 'var(--foreground)' }}>
        <div className="flex flex-wrap gap-2">
          {PREVIEW_KEYS.map((key) => (
            <div key={key} className="flex h-14 w-20 flex-col justify-end rounded-md p-1 text-[10px]"
              style={{ background: `var(--${key})`, color: 'var(--foreground)', outline: '1px solid var(--border)' }}>
              {key}
            </div>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-3">
          <button type="button" className="btn-theme-primary px-4 py-2 text-sm">Primary</button>
          <button type="button" className="btn-theme-secondary px-4 py-2 text-sm">Secondary</button>
          <span className="text-sm text-muted-foreground">Muted caption text</span>
        </div>
      </div>

      <h2 className="mt-8 font-medium">Presets <span className="opacity-50">({presets.length})</span></h2>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="theme-presets">
        {presets.map((preset) => (
          <button key={preset.name} type="button" data-testid={`preset-${preset.name}`}
            className="rounded border border-hairline p-2 text-left text-xs hover:border-foreground/40"
            onClick={() => update(structuredClone(preset.tokens))}>
            <span className="mb-2 flex gap-1">
              {PREVIEW_KEYS.slice(0, 5).map((key) => (
                <span key={key} className="h-4 w-4 rounded-sm"
                  style={{ background: preset.tokens.light[key], outline: '1px solid var(--border)' }} />
              ))}
            </span>
            {preset.name}
          </button>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Colors</h2>
      <div className="mt-3 flex flex-wrap gap-4">
        {(['primary', 'accent'] as const).map((key) => (
          <label key={key} className="text-xs">
            {key} (oklch, both modes)
            <input type="text" value={draft.light[key]} data-testid={`color-${key}`} spellCheck={false}
              className="input-theme mt-1 w-64 font-mono text-[11px]"
              onChange={(event) => update(shared(draft, key, event.target.value))} />
          </label>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Fonts</h2>
      <div className="mt-3 flex flex-wrap gap-6">
        {(['sans', 'serif', 'mono'] as const).map((slot) => (
          <label key={slot} className="text-sm">
            {slot === 'sans' ? 'body (sans)' : slot === 'serif' ? 'heading (serif)' : 'mono'}
            <select value={draft.fonts[slot]} data-testid={`font-${slot}`}
              className="select-theme mt-1 block w-48"
              onChange={(event) => update({ ...draft, fonts: { ...draft.fonts, [slot]: event.target.value as ThemeTokens['fonts'][typeof slot] } })}>
              {FONTS.map((font) => <option key={font}>{font}</option>)}
            </select>
          </label>
        ))}
      </div>

      <h2 className="mt-8 font-medium">Radius</h2>
      <div className="mt-3">
        <input type="text" value={draft.radius} data-testid="theme-radius" spellCheck={false}
          className="input-theme w-32 font-mono text-sm"
          onChange={(event) => update({ ...draft, radius: event.target.value })} />
      </div>
    </div>
  );
}
