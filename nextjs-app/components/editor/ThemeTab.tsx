'use client';

import { useEffect, useRef, useState } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import {
  getComposerTheme, publishComposerTheme, putComposerTheme,
  type ThemePreset,
} from '@/lib/composer';
import { FONTS, type ThemeTokens } from '@/lib/theme';

/**
 * The THEME tab (design v2, screen 4): the theme editor lives inside the
 * composer sidebar, Odoo-style — grouped sections, label-left control-right
 * rows, curated choices only (no raw pixel inputs, by design).
 *
 * Draft theme edits save debounced like /editor/theme does, and the DRAFT
 * canvas renders the draft theme, so `onSaved` (a canvas reload) shows every
 * change live on the page. Publishing the theme is site-wide and separate
 * from page publish.
 */

const COLOR_KEYS = ['o-color-1', 'o-color-2', 'o-color-3', 'o-color-4', 'o-color-5'] as const;

function Seg<T extends string>({
  value, options, onChange, testid,
}: {
  value: T;
  options: readonly T[];
  onChange: (next: T) => void;
  testid: string;
}) {
  return (
    <div
      className="grid overflow-hidden rounded-md border text-center"
      style={{
        gridTemplateColumns: `repeat(${options.length}, 1fr)`,
        borderColor: 'var(--cx-line)', background: 'var(--cx-bg2)',
      }}
      data-testid={testid}
    >
      {options.map((option) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          data-value={option}
          data-on={option === value}
          className="px-1 py-1.5 text-[12px] capitalize"
          style={option === value
            ? { background: 'var(--cx-brand)', color: '#fff' }
            : { color: 'var(--cx-mut)' }}
        >
          {option}
        </button>
      ))}
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 py-1.5">
      <label className="flex-1 text-[13px]" style={{ color: 'var(--cx-ink)' }}>{label}</label>
      <div className="w-[180px] shrink-0">{children}</div>
    </div>
  );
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
        // The draft canvas renders the DRAFT theme — reloading it is what
        // makes theme editing feel live.
        onSaved();
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'Save failed');
      }
    }, 600);
  }

  if (!draft) return <p className="composer-hint">{status || 'Loading theme…'}</p>;

  return (
    <div data-testid="theme-tab">
      <div className="composer-sechead">Colors</div>
      <div className="flex items-center gap-2 py-2">
        {COLOR_KEYS.map((key) => (
          <label key={key} className="cursor-pointer">
            <input
              type="color"
              value={draft.colors[key]}
              data-testid={`color-${key}`}
              className="sr-only"
              onChange={(event) => update({
                ...draft,
                colors: { ...draft.colors, [key]: event.target.value.toUpperCase() },
              })}
            />
            <span
              className="block h-8 w-8 rounded-full border"
              style={{ background: draft.colors[key], borderColor: 'var(--cx-line)' }}
              title={key}
            />
          </label>
        ))}
      </div>
      <button
        type="button"
        className="composer-ghostbtn !text-[13px]"
        style={{ color: 'var(--cx-ink)' }}
        onClick={() => setShowPresets((current) => !current)}
        data-testid="theme-presets-toggle"
      >
        {showPresets ? '▼' : '▶'} Color presets
      </button>
      {showPresets && (
        <div className="mt-2 grid max-h-56 grid-cols-2 gap-2 overflow-y-auto pr-1" data-testid="theme-presets">
          {presets.map((preset) => (
            <button
              key={preset.name}
              type="button"
              data-testid={`preset-${preset.name}`}
              className="composer-preset !cursor-pointer"
              onClick={() => update({
                // A preset is a PALETTE; keep the author's typography and
                // spacing (they predate presets — see theme tokens v2 spec).
                ...structuredClone(preset.tokens),
                typography: draft.typography,
                spacing: draft.spacing,
              })}
            >
              <span className="mb-1 flex gap-1">
                {COLOR_KEYS.map((key) => (
                  <span
                    key={key}
                    className="h-3.5 w-3.5 rounded-sm"
                    style={{ background: preset.tokens.colors[key] }}
                  />
                ))}
              </span>
              <span className="text-[11px]">{preset.name}</span>
            </button>
          ))}
        </div>
      )}

      <div className="composer-sechead">Typography</div>
      <Row label="Headings font">
        <select
          value={draft.fonts.headings}
          data-testid="font-headings"
          onChange={(event) => update({
            ...draft,
            fonts: { ...draft.fonts, headings: event.target.value as ThemeTokens['fonts']['headings'] },
          })}
        >
          {FONTS.map((font) => <option key={font}>{font}</option>)}
        </select>
      </Row>
      <Row label="Body font">
        <select
          value={draft.fonts.body}
          data-testid="font-body"
          onChange={(event) => update({
            ...draft,
            fonts: { ...draft.fonts, body: event.target.value as ThemeTokens['fonts']['body'] },
          })}
        >
          {FONTS.map((font) => <option key={font}>{font}</option>)}
        </select>
      </Row>
      <Row label="Type scale">
        <Seg
          value={draft.typography.scale}
          options={['compact', 'editorial', 'display'] as const}
          testid="type-scale"
          onChange={(scale) => update({ ...draft, typography: { ...draft.typography, scale } })}
        />
      </Row>
      <Row label="Heading weight">
        <Seg
          value={draft.typography.heading_weight}
          options={['regular', 'medium', 'semibold'] as const}
          testid="heading-weight"
          onChange={(heading_weight) => update({ ...draft, typography: { ...draft.typography, heading_weight } })}
        />
      </Row>

      <div className="composer-sechead">Rhythm</div>
      <Row label="Section spacing">
        <Seg
          value={draft.spacing.density}
          options={['compact', 'editorial', 'airy'] as const}
          testid="spacing-density"
          onChange={(density) => update({ ...draft, spacing: { density } })}
        />
      </Row>

      <div className="composer-sechead">Buttons</div>
      <Row label="Primary style">
        <Seg
          value={draft.buttons.primary_style}
          options={['fill', 'outline', 'flat'] as const}
          testid="btn-primary-style"
          onChange={(primary_style) => update({ ...draft, buttons: { ...draft.buttons, primary_style } })}
        />
      </Row>
      <Row label="Secondary style">
        <Seg
          value={draft.buttons.secondary_style}
          options={['fill', 'outline', 'flat'] as const}
          testid="btn-secondary-style"
          onChange={(secondary_style) => update({ ...draft, buttons: { ...draft.buttons, secondary_style } })}
        />
      </Row>
      <Row label="Radius">
        <Seg
          value={draft.buttons.radius}
          options={['0', '0.25rem', '0.5rem', '2rem'] as const}
          testid="btn-radius"
          onChange={(radius) => update({ ...draft, buttons: { ...draft.buttons, radius } })}
        />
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
        Every control is a curated choice, so any combination stays on-theme.
        Changes preview on the canvas as you edit; saving restyles the
        whole site.
      </p>
    </div>
  );
}
