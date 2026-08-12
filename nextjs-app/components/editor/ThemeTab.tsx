'use client';

import { useEffect, useRef, useState } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import {
  getComposerTheme, publishComposerTheme, putComposerTheme,
  type ThemePreset,
} from '@/lib/composer';
import { FONTS, type ThemeTokens } from '@/lib/theme';

/**
 * The THEME tab: the shadcn/tweakcn theme editor inside the composer sidebar.
 * Curated choices only — a preset gallery (each preset is a full light+dark
 * palette), the primary colour, the three font families and the corner radius.
 * Fine-grained per-token editing lives in the standalone /editor/theme page.
 *
 * Draft edits save debounced; the DRAFT canvas renders the draft theme, so
 * `onSaved` (a canvas reload) shows every change live.
 */

// The swatches shown on a preset tile — the load-bearing light-mode tokens.
const SWATCH_KEYS = ['primary', 'secondary', 'accent', 'muted', 'foreground'] as const;

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-1.5">
      <label className="flex-1 text-[13px]" style={{ color: 'var(--cx-ink)' }}>{label}</label>
      <div className="w-[180px] shrink-0">{children}</div>
    </div>
  );
}

/** Set a colour token in both palettes — primary is usually shared, and it
 *  keeps the ring/sidebar-primary that echo it consistent. */
function withPrimary(draft: ThemeTokens, value: string): ThemeTokens {
  return {
    ...draft,
    light: { ...draft.light, primary: value, ring: value, 'sidebar-primary': value, 'sidebar-ring': value },
    dark: { ...draft.dark, primary: value, ring: value, 'sidebar-primary': value, 'sidebar-ring': value },
  };
}

export default function ThemeTab({ onSaved }: { onSaved: () => void }) {
  const [draft, setDraft] = useState<ThemeTokens | null>(null);
  const [presets, setPresets] = useState<ThemePreset[]>([]);
  const [showPresets, setShowPresets] = useState(false);
  const [status, setStatus] = useState('');
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    getComposerTheme()
      .then((data) => { setDraft(data.draft); setPresets(data.presets); })
      .catch((error: unknown) => {
        setStatus(error instanceof ApiCallError && (error.status === 401 || error.status === 403)
          ? 'Editor access required'
          : 'Failed to load the theme');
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
        onSaved();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Save failed');
      }
    }, 600);
  }

  if (!draft) return <p className="composer-hint">{status || 'Loading theme…'}</p>;

  return (
    <div data-testid="theme-tab">
      <div className="composer-sechead">Presets</div>
      <button
        type="button"
        className="composer-ghostbtn !text-[13px]"
        style={{ color: 'var(--cx-ink)' }}
        onClick={() => setShowPresets((current) => !current)}
        data-testid="theme-presets-toggle"
      >
        {showPresets ? '▼' : '▶'} {draft.preset_name} · browse {presets.length} presets
      </button>
      {showPresets && (
        <div className="mt-2 grid max-h-64 grid-cols-2 gap-2 overflow-y-auto pr-1" data-testid="theme-presets">
          {presets.map((preset) => (
            <button
              key={preset.name}
              type="button"
              data-testid={`preset-${preset.name}`}
              className="composer-preset !cursor-pointer"
              onClick={() => update(structuredClone(preset.tokens))}
            >
              <span className="mb-1 flex gap-1">
                {SWATCH_KEYS.map((key) => (
                  <span key={key} className="h-3.5 w-3.5 rounded-sm"
                    style={{ background: preset.tokens.light[key] }} />
                ))}
              </span>
              <span className="text-[11px]">{preset.name}</span>
            </button>
          ))}
        </div>
      )}

      <div className="composer-sechead">Brand</div>
      <Row label="Primary (oklch)">
        <input
          type="text"
          value={draft.light.primary}
          data-testid="theme-primary"
          spellCheck={false}
          onChange={(event) => update(withPrimary(draft, event.target.value))}
        />
      </Row>

      <div className="composer-sechead">Typography</div>
      <Row label="Body font">
        <select value={draft.fonts.sans} data-testid="font-sans"
          onChange={(event) => update({ ...draft, fonts: { ...draft.fonts, sans: event.target.value as ThemeTokens['fonts']['sans'] } })}>
          {FONTS.map((font) => <option key={font}>{font}</option>)}
        </select>
      </Row>
      <Row label="Heading font">
        <select value={draft.fonts.serif} data-testid="font-serif"
          onChange={(event) => update({ ...draft, fonts: { ...draft.fonts, serif: event.target.value as ThemeTokens['fonts']['serif'] } })}>
          {FONTS.map((font) => <option key={font}>{font}</option>)}
        </select>
      </Row>
      <Row label="Mono font">
        <select value={draft.fonts.mono} data-testid="font-mono"
          onChange={(event) => update({ ...draft, fonts: { ...draft.fonts, mono: event.target.value as ThemeTokens['fonts']['mono'] } })}>
          {FONTS.map((font) => <option key={font}>{font}</option>)}
        </select>
      </Row>

      <div className="composer-sechead">Shape</div>
      <Row label="Corner radius">
        <input type="text" value={draft.radius} data-testid="theme-radius" spellCheck={false}
          onChange={(event) => update({ ...draft, radius: event.target.value })} />
      </Row>

      <div className="mt-4 flex items-center gap-3">
        <button
          type="button"
          className="composer-save"
          data-testid="theme-publish"
          onClick={async () => {
            if (saveTimer.current) clearTimeout(saveTimer.current);
            try {
              await primeCsrf();
              await putComposerTheme(draft);
              const result = await publishComposerTheme();
              setStatus(`Saved — theme v${result.version} live`);
            } catch (error) {
              setStatus(error instanceof Error ? error.message : 'Publish failed');
            }
          }}
        >
          Save theme
        </button>
        <span className="text-[12px]" style={{ color: 'var(--cx-mut)' }} data-testid="theme-status">
          {status}
        </span>
      </div>
      <p className="composer-hint">
        Presets carry a full light + dark palette. Changes preview on the canvas
        as you edit; saving restyles the whole site. Visitors switch light/dark
        from the site header.
      </p>
    </div>
  );
}
