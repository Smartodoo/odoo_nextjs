'use client';

import { useId, useState, type ReactNode } from 'react';

import MediaLibrary from './MediaLibrary';

/**
 * Controlled inputs for the props forms. Plain Tailwind, no form library.
 *
 * These fields carry `maxLength`/`min`/`max` hints so the browser nudges an
 * author before a round-trip, but NOTHING here decides whether a value is
 * legal — `utils/blocks.py::validate_content` does, and its 422 message is what
 * the shell shows. The hints and the Python caps are therefore allowed to drift
 * in the harmless direction only: a hint may be missing, never stricter.
 */

export type CtaValue = { label: string; href: string };
export type ImageValue = { attachment_id: number; url: string; alt: string };

const inputClass =
  'mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm outline-none transition focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-900 dark:focus:border-neutral-100';

const labelClass = 'block text-sm';
const captionClass = 'mb-1 block font-medium';

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className={labelClass}>
      <span className={captionClass}>{label}</span>
      {children}
    </label>
  );
}

export function TextField({
  label,
  name,
  value,
  onChange,
  maxLength,
  placeholder,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  placeholder?: string;
}) {
  return (
    <Row label={label}>
      <input
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        data-testid={`field-${name}`}
        className={inputClass}
      />
    </Row>
  );
}

export function TextAreaField({
  label,
  name,
  value,
  onChange,
  maxLength,
  rows = 3,
}: {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  rows?: number;
}) {
  return (
    <Row label={label}>
      <textarea
        value={value}
        rows={rows}
        maxLength={maxLength}
        onChange={(event) => onChange(event.target.value)}
        data-testid={`field-${name}`}
        className={inputClass}
      />
    </Row>
  );
}

export function SelectField({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  name: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <Row label={label}>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        data-testid={`field-${name}`}
        className={inputClass}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

export function ToggleField({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  name: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm font-medium">
      <input
        type="checkbox"
        checked={value}
        onChange={(event) => onChange(event.target.checked)}
        data-testid={`field-${name}`}
        className="h-4 w-4 rounded border-neutral-300 dark:border-neutral-700"
      />
      {label}
    </label>
  );
}

export function NumberField({
  label,
  name,
  value,
  onChange,
  min,
  max,
  nullable = false,
}: {
  label: string;
  name: string;
  value: number | null;
  onChange: (value: number | null) => void;
  min?: number;
  max?: number;
  nullable?: boolean;
}) {
  return (
    <Row label={label}>
      <input
        type="number"
        min={min}
        max={max}
        value={value === null ? '' : value}
        onChange={(event) => {
          const raw = event.target.value;
          // An empty box is "absent", not 0 — Odoo reads null as "use the
          // default" for `limit` and "no filter" for `category_id`, and 0
          // would fail the 1..N range instead.
          if (raw === '') {
            onChange(nullable ? null : null);
            return;
          }
          const parsed = Number(raw);
          onChange(Number.isFinite(parsed) ? Math.trunc(parsed) : null);
        }}
        data-testid={`field-${name}`}
        className={inputClass}
      />
    </Row>
  );
}

/**
 * An optional {label, href} pair.
 *
 * Absent is `null`, never `{label:'', href:''}`: Odoo's `_object` treats None,
 * '' and {} as "absent" but validates a PRESENT object strictly, so an empty
 * pair is a 422 ("A required text field is missing") rather than "no button".
 * The Remove button is the only way to get back to absent.
 */
export function LinkField({
  label,
  name,
  value,
  onChange,
  required = false,
}: {
  label: string;
  name: string;
  value: CtaValue | null;
  onChange: (value: CtaValue | null) => void;
  required?: boolean;
}) {
  if (!value) {
    return (
      <div className="text-sm">
        <span className={captionClass}>{label}</span>
        <button
          type="button"
          onClick={() => onChange({ label: 'Learn more', href: '/shop' })}
          data-testid={`field-${name}-add`}
          className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium dark:border-neutral-700"
        >
          Add link
        </button>
      </div>
    );
  }
  return (
    <fieldset className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <legend className="px-1 text-sm font-medium">{label}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          label="Button text"
          name={`${name}-label`}
          value={value.label}
          maxLength={80}
          onChange={(next) => onChange({ ...value, label: next })}
        />
        <TextField
          label="Link"
          name={`${name}-href`}
          value={value.href}
          maxLength={500}
          placeholder="/shop or https://…"
          onChange={(next) => onChange({ ...value, href: next })}
        />
      </div>
      {!required && (
        <button
          type="button"
          onClick={() => onChange(null)}
          data-testid={`field-${name}-remove`}
          className="mt-2 text-xs text-red-700 underline dark:text-red-400"
        >
          Remove link
        </button>
      )}
    </fieldset>
  );
}

/**
 * An image reference, chosen from the media library.
 *
 * The {attachment_id, url} pair always comes from `MediaLibrary.onPick`, which
 * copies BOTH from one API record — the URL's leading integer must equal the
 * attachment id or the block fails validation on both sides, and typing either
 * by hand is exactly how that pairing breaks.
 */
export function ImageField({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  name: string;
  value: ImageValue | null;
  onChange: (value: ImageValue | null) => void;
}) {
  const [picking, setPicking] = useState(false);
  const headingId = useId();

  return (
    <div className="text-sm" aria-labelledby={headingId}>
      <span id={headingId} className={captionClass}>
        {label}
      </span>
      <div className="flex items-start gap-3">
        {value ? (
          // An Odoo-served /web/image path in an editor-only control; next/image
          // would add a loader hop the public page never pays.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={value.url}
            alt=""
            data-testid={`field-${name}-thumb`}
            className="h-16 w-16 rounded-lg object-cover ring-1 ring-neutral-200 dark:ring-neutral-800"
          />
        ) : (
          <div className="flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-neutral-300 text-xs text-neutral-400 dark:border-neutral-700">
            none
          </div>
        )}
        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setPicking(true)}
            data-testid={`field-${name}-choose`}
            className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium dark:border-neutral-700"
          >
            Choose image
          </button>
          {value && (
            <button
              type="button"
              onClick={() => onChange(null)}
              data-testid={`field-${name}-clear`}
              className="text-xs text-red-700 underline dark:text-red-400"
            >
              Clear
            </button>
          )}
        </div>
      </div>
      {value && (
        <div className="mt-2">
          <TextField
            label="Alt text"
            name={`${name}-alt`}
            value={value.alt}
            maxLength={200}
            onChange={(alt) => onChange({ ...value, alt })}
          />
        </div>
      )}
      {picking && (
        <MediaLibrary
          onClose={() => setPicking(false)}
          onPick={(picked) => {
            onChange({ ...picked, alt: value?.alt ?? '' });
            setPicking(false);
          }}
        />
      )}
    </div>
  );
}

/** Generic add/remove/reorder over a list of objects. */
export function ListField<T>({
  label,
  name,
  items,
  onChange,
  create,
  render,
  min = 1,
  max,
}: {
  label: string;
  name: string;
  items: T[];
  onChange: (items: T[]) => void;
  create: () => T;
  render: (item: T, update: (next: T) => void, index: number) => ReactNode;
  min?: number;
  max?: number;
}) {
  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <fieldset className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <legend className="px-1 text-sm font-medium">
        {label} ({items.length})
      </legend>
      <ul className="space-y-3">
        {items.map((item, index) => (
          <li
            key={index}
            data-testid={`${name}-item`}
            className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
          >
            <div className="mb-2 flex items-center justify-end gap-1">
              <button
                type="button"
                disabled={index === 0}
                onClick={() => move(index, -1)}
                aria-label="Move item up"
                data-testid={`${name}-item-up`}
                className="rounded border border-neutral-200 px-1.5 py-0.5 text-xs disabled:opacity-40 dark:border-neutral-700"
              >
                ↑
              </button>
              <button
                type="button"
                disabled={index === items.length - 1}
                onClick={() => move(index, 1)}
                aria-label="Move item down"
                data-testid={`${name}-item-down`}
                className="rounded border border-neutral-200 px-1.5 py-0.5 text-xs disabled:opacity-40 dark:border-neutral-700"
              >
                ↓
              </button>
              <button
                type="button"
                disabled={items.length <= min}
                onClick={() => onChange(items.filter((_, at) => at !== index))}
                data-testid={`${name}-item-remove`}
                className="rounded border border-red-200 px-1.5 py-0.5 text-xs text-red-700 disabled:opacity-40 dark:border-red-900 dark:text-red-400"
              >
                Remove
              </button>
            </div>
            {render(item, (next) => onChange(items.map((old, at) => (at === index ? next : old))), index)}
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={max !== undefined && items.length >= max}
        onClick={() => onChange([...items, create()])}
        data-testid={`${name}-add`}
        className="mt-3 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium disabled:opacity-40 dark:border-neutral-700"
      >
        Add item
      </button>
    </fieldset>
  );
}

/** A list of plain strings (pricing-plan features). */
export function StringListField({
  label,
  name,
  items,
  onChange,
  max,
  maxLength,
}: {
  label: string;
  name: string;
  items: string[];
  onChange: (items: string[]) => void;
  max?: number;
  maxLength?: number;
}) {
  return (
    <div className="text-sm">
      <span className={captionClass}>{label}</span>
      <ul className="space-y-2">
        {items.map((item, index) => (
          <li key={index} className="flex gap-2">
            <input
              value={item}
              maxLength={maxLength}
              onChange={(event) =>
                onChange(items.map((old, at) => (at === index ? event.target.value : old)))
              }
              data-testid={`${name}-item`}
              className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900"
            />
            <button
              type="button"
              onClick={() => onChange(items.filter((_, at) => at !== index))}
              aria-label="Remove entry"
              className="shrink-0 rounded border border-red-200 px-2 text-xs text-red-700 dark:border-red-900 dark:text-red-400"
            >
              ✕
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={max !== undefined && items.length >= max}
        onClick={() => onChange([...items, ''])}
        data-testid={`${name}-add`}
        className="mt-2 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium disabled:opacity-40 dark:border-neutral-700"
      >
        Add entry
      </button>
    </div>
  );
}
