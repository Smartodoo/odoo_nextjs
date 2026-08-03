'use client';

import TiptapField from './TiptapField';
import {
  ImageField,
  LinkField,
  ListField,
  NumberField,
  SelectField,
  StringListField,
  TextAreaField,
  TextField,
  ToggleField,
  type CtaValue,
  type ImageValue,
} from './fields';
import type { EditorBlock } from './defaults';

/**
 * One form per block type, covering EVERY prop in the registry.
 *
 * The shapes and caps mirror `odoo-addon/website_api/utils/blocks.py`, which is
 * the authority: this file decides which control an author gets, never whether
 * a value is acceptable. When the two disagree the save 422s and the shell
 * shows Odoo's message — that is the intended failure mode, not a bug to paper
 * over with a client-side check.
 *
 * Every edit produces a NEW props object (nothing is mutated in place), so the
 * shell's dirty flag stays a single boolean instead of a deep comparison.
 */

type Props = Record<string, unknown>;

// -- readers: the stored JSON is whatever Odoo last accepted, which is not
// necessarily what this build expects. Every reader answers a usable value.

const str = (props: Props, key: string): string =>
  typeof props[key] === 'string' ? (props[key] as string) : '';

const num = (props: Props, key: string): number | null =>
  typeof props[key] === 'number' ? (props[key] as number) : null;

const bool = (props: Props, key: string): boolean => props[key] === true;

function plain(value: unknown): Props {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Props) : {};
}

function rows(props: Props, key: string): Props[] {
  const value = props[key];
  return Array.isArray(value) ? value.map(plain) : [];
}

function strings(props: Props, key: string): string[] {
  const value = props[key];
  return Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item : '')) : [];
}

/** Absent stays absent: Odoo reads None/''/{} as "no link". */
function link(props: Props, key: string): CtaValue | null {
  const value = props[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const object = value as Props;
  return { label: str(object, 'label'), href: str(object, 'href') };
}

/**
 * An image is only usable when it carries BOTH halves of the pairing the two
 * validators check; a half-written one reads as absent rather than as an image
 * that will 422 on save.
 */
function image(props: Props, key: string): ImageValue | null {
  const value = props[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const object = value as Props;
  const id = num(object, 'attachment_id');
  const url = str(object, 'url');
  if (id === null || !url) return null;
  return { attachment_id: id, url, alt: str(object, 'alt') };
}

export default function BlockPropsForm({
  block,
  onChange,
}: {
  block: EditorBlock;
  onChange: (props: Props) => void;
}) {
  const props = block.props ?? {};
  const set = (key: string, value: unknown) => onChange({ ...props, [key]: value });
  /** Rewrite one row of a list prop, leaving its untouched keys alone. */
  const setRows = (key: string, next: Props[]) => set(key, next);

  switch (block.type) {
    case 'hero':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <TextAreaField
            label="Subtitle"
            name="subtitle"
            value={str(props, 'subtitle')}
            maxLength={500}
            onChange={(value) => set('subtitle', value)}
          />
          <LinkField
            label="Primary button"
            name="primary_cta"
            value={link(props, 'primary_cta')}
            onChange={(value) => set('primary_cta', value)}
          />
          <LinkField
            label="Secondary button"
            name="secondary_cta"
            value={link(props, 'secondary_cta')}
            onChange={(value) => set('secondary_cta', value)}
          />
          <ImageField
            label="Image"
            name="image"
            value={image(props, 'image')}
            onChange={(value) => set('image', value)}
          />
          <SelectField
            label="Alignment"
            name="align"
            value={str(props, 'align') || 'center'}
            options={[
              { value: 'center', label: 'Centered' },
              { value: 'left', label: 'Left' },
            ]}
            onChange={(value) => set('align', value)}
          />
          <SelectField
            label="Layout"
            name="variant"
            value={str(props, 'variant') || 'standard'}
            options={[
              { value: 'standard', label: 'Standard (media below)' },
              { value: 'split', label: 'Split (media beside)' },
              { value: 'minimal', label: 'Minimal (compact)' },
            ]}
            onChange={(value) => set('variant', value)}
          />
        </div>
      );

    case 'rich_text':
      return (
        <TiptapField
          label="Body"
          name="html"
          value={str(props, 'html')}
          onChange={(value) => set('html', value)}
        />
      );

    case 'columns':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <ListField<Props>
            label="Columns"
            name="columns"
            items={rows(props, 'columns')}
            max={4}
            create={() => ({ heading: 'New column', html: '<p>Text.</p>' })}
            onChange={(next) => setRows('columns', next)}
            render={(item, update) => (
              <div className="space-y-3">
                <TextField
                  label="Heading"
                  name="heading"
                  value={str(item, 'heading')}
                  maxLength={120}
                  onChange={(value) => update({ ...item, heading: value })}
                />
                <TiptapField
                  label="Text"
                  name="column-html"
                  value={str(item, 'html')}
                  onChange={(value) => update({ ...item, html: value })}
                />
              </div>
            )}
          />
        </div>
      );

    case 'image_text':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <TiptapField
            label="Text"
            name="html"
            value={str(props, 'html')}
            onChange={(value) => set('html', value)}
          />
          <ImageField
            label="Image"
            name="image"
            value={image(props, 'image')}
            onChange={(value) => set('image', value)}
          />
          <SelectField
            label="Image side"
            name="side"
            value={str(props, 'side') || 'left'}
            options={[
              { value: 'left', label: 'Left' },
              { value: 'right', label: 'Right' },
            ]}
            onChange={(value) => set('side', value)}
          />
        </div>
      );

    case 'feature_grid':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <SelectField
            label="Layout"
            name="variant"
            value={str(props, 'variant') || 'grid'}
            options={[
              { value: 'grid', label: 'Grid (three-up)' },
              { value: 'rows', label: 'Rows (narrow list)' },
            ]}
            onChange={(value) => set('variant', value)}
          />
          <ListField<Props>
            label="Features"
            name="items"
            items={rows(props, 'items')}
            max={12}
            create={() => ({ icon: '✨', title: 'New feature', text: '' })}
            onChange={(next) => setRows('items', next)}
            render={(item, update) => (
              <div className="space-y-3">
                <TextField
                  label="Icon (emoji)"
                  name="icon"
                  value={str(item, 'icon')}
                  // 8 CODE POINTS in Odoo, which is not what maxLength counts;
                  // it is a nudge, and the server has the final word.
                  maxLength={8}
                  onChange={(value) => update({ ...item, icon: value })}
                />
                <TextField
                  label="Title"
                  name="item-title"
                  value={str(item, 'title')}
                  maxLength={120}
                  onChange={(value) => update({ ...item, title: value })}
                />
                <TextAreaField
                  label="Text"
                  name="item-text"
                  value={str(item, 'text')}
                  maxLength={500}
                  onChange={(value) => update({ ...item, text: value })}
                />
              </div>
            )}
          />
        </div>
      );

    case 'logo_strip':
      return (
        <div className="space-y-4">
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <ListField<Props>
            label="Logos"
            name="logos"
            items={rows(props, 'logos')}
            max={12}
            create={() => ({ name: 'Brand' })}
            onChange={(next) => setRows('logos', next)}
            render={(item, update) => (
              <div className="space-y-3">
                <TextField
                  label="Name"
                  name="logo-name"
                  value={str(item, 'name')}
                  maxLength={80}
                  onChange={(value) => update({ ...item, name: value })}
                />
                <ImageField
                  label="Logo image"
                  name="logo-image"
                  value={image(item, 'image')}
                  onChange={(value) => update({ ...item, image: value })}
                />
              </div>
            )}
          />
        </div>
      );

    case 'stats':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <ListField<Props>
            label="Stats"
            name="items"
            items={rows(props, 'items')}
            max={8}
            create={() => ({ value: '0', label: 'New stat' })}
            onChange={(next) => setRows('items', next)}
            render={(item, update) => (
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField
                  label="Value"
                  name="stat-value"
                  value={str(item, 'value')}
                  maxLength={40}
                  onChange={(value) => update({ ...item, value })}
                />
                <TextField
                  label="Label"
                  name="stat-label"
                  value={str(item, 'label')}
                  maxLength={120}
                  onChange={(value) => update({ ...item, label: value })}
                />
              </div>
            )}
          />
        </div>
      );

    case 'testimonials':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <SelectField
            label="Layout"
            name="variant"
            value={str(props, 'variant') || 'grid'}
            options={[
              { value: 'grid', label: 'Grid (quote wall)' },
              { value: 'spotlight', label: 'Spotlight (one large quote)' },
            ]}
            onChange={(value) => set('variant', value)}
          />
          <ListField<Props>
            label="Quotes"
            name="items"
            items={rows(props, 'items')}
            max={6}
            create={() => ({ quote: 'A short quote.', author: 'Name', role: '' })}
            onChange={(next) => setRows('items', next)}
            render={(item, update) => (
              <div className="space-y-3">
                <TextAreaField
                  label="Quote"
                  name="quote"
                  value={str(item, 'quote')}
                  maxLength={600}
                  onChange={(value) => update({ ...item, quote: value })}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextField
                    label="Author"
                    name="author"
                    value={str(item, 'author')}
                    maxLength={120}
                    onChange={(value) => update({ ...item, author: value })}
                  />
                  <TextField
                    label="Role"
                    name="role"
                    value={str(item, 'role')}
                    maxLength={120}
                    onChange={(value) => update({ ...item, role: value })}
                  />
                </div>
              </div>
            )}
          />
        </div>
      );

    case 'pricing_table':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <ListField<Props>
            label="Plans"
            name="plans"
            items={rows(props, 'plans')}
            max={4}
            create={() => ({
              name: 'Plan',
              price: 'Free',
              period: '',
              features: [],
              highlighted: false,
            })}
            onChange={(next) => setRows('plans', next)}
            render={(item, update) => (
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-3">
                  <TextField
                    label="Name"
                    name="plan-name"
                    value={str(item, 'name')}
                    maxLength={80}
                    onChange={(value) => update({ ...item, name: value })}
                  />
                  {/* Marketing COPY, not arithmetic — Odoo owns every real
                      price, and this string never reaches an order. */}
                  <TextField
                    label="Price (text)"
                    name="plan-price"
                    value={str(item, 'price')}
                    maxLength={40}
                    onChange={(value) => update({ ...item, price: value })}
                  />
                  <TextField
                    label="Period"
                    name="plan-period"
                    value={str(item, 'period')}
                    maxLength={40}
                    onChange={(value) => update({ ...item, period: value })}
                  />
                </div>
                <StringListField
                  label="Features"
                  name="plan-features"
                  items={strings(item, 'features')}
                  max={12}
                  maxLength={120}
                  onChange={(value) => update({ ...item, features: value })}
                />
                <LinkField
                  label="Button"
                  name="plan-cta"
                  value={link(item, 'cta')}
                  onChange={(value) => update({ ...item, cta: value })}
                />
                <ToggleField
                  label="Highlighted"
                  name="plan-highlighted"
                  value={bool(item, 'highlighted')}
                  onChange={(value) => update({ ...item, highlighted: value })}
                />
              </div>
            )}
          />
        </div>
      );

    case 'faq':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <ListField<Props>
            label="Questions"
            name="items"
            items={rows(props, 'items')}
            max={20}
            create={() => ({ q: 'A question?', a: '<p>The answer.</p>' })}
            onChange={(next) => setRows('items', next)}
            render={(item, update) => (
              <div className="space-y-3">
                <TextField
                  label="Question"
                  name="question"
                  value={str(item, 'q')}
                  maxLength={300}
                  onChange={(value) => update({ ...item, q: value })}
                />
                <TiptapField
                  label="Answer"
                  name="answer"
                  value={str(item, 'a')}
                  onChange={(value) => update({ ...item, a: value })}
                />
              </div>
            )}
          />
        </div>
      );

    case 'cta':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <TextAreaField
            label="Text"
            name="text"
            value={str(props, 'text')}
            maxLength={500}
            onChange={(value) => set('text', value)}
          />
          {/* `button` is REQUIRED here (_CTA_REQUIRED), so no remove control. */}
          <LinkField
            label="Button"
            name="button"
            required
            value={link(props, 'button')}
            onChange={(value) => set('button', value)}
          />
          <SelectField
            label="Layout"
            name="variant"
            value={str(props, 'variant') || 'panel'}
            options={[
              { value: 'panel', label: 'Panel (rounded card)' },
              { value: 'band', label: 'Band (full width)' },
              { value: 'split', label: 'Split (button beside text)' },
            ]}
            onChange={(value) => set('variant', value)}
          />
        </div>
      );

    case 'product_grid':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <NumberField
            label="How many products"
            name="limit"
            value={num(props, 'limit')}
            min={1}
            max={12}
            onChange={(value) => set('limit', value)}
          />
          <NumberField
            label="Category id (optional)"
            name="category_id"
            value={num(props, 'category_id')}
            min={1}
            nullable
            onChange={(value) => set('category_id', value)}
          />
        </div>
      );

    case 'newsletter':
      return (
        <div className="space-y-4">
          <TextField
            label="Kicker (small label above the section)"
            name="kicker"
            value={str(props, 'kicker')}
            maxLength={80}
            onChange={(value) => set('kicker', value)}
          />
          <TextField
            label="Title"
            name="title"
            value={str(props, 'title')}
            maxLength={200}
            onChange={(value) => set('title', value)}
          />
          <TextAreaField
            label="Text"
            name="text"
            value={str(props, 'text')}
            maxLength={500}
            onChange={(value) => set('text', value)}
          />
        </div>
      );

    default:
      // Reached only for a type this build does not know; BlockCard already
      // disables Edit for those, so this is the belt to that braces.
      return (
        <p className="text-xs text-neutral-500">
          No form for “{block.type}”. Remove this block to save the page.
        </p>
      );
  }
}
