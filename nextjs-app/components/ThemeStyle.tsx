import { draftMode } from 'next/headers';

import { odooFetch } from '@/lib/odoo';
import { parseTheme, themeCss, type ThemeTokens } from '@/lib/theme';

/**
 * Fetches the theme and returns the CSS text for the <style> block the layout
 * injects: `:root { …base + light… }` and `.dark { …dark… }`. Both palettes
 * ship on every page (ISR-safe — the payload is identical for all users); the
 * no-flash script toggles the `.dark` class per visitor.
 *
 * Published path: ISR-cached, tagged 'theme' — the tag a publish enqueues
 * through the outbox, so every page (this fetch is part of all of them) purges
 * on a theme publish.
 *
 * Draft Mode: the editor preview session sees the DRAFT tokens, no-store, with
 * the session forwarded so @require_editor authorises it. Errors fall back to
 * the published theme; parseTheme fails closed to DEFAULT_THEME beneath that.
 */
export async function themeStyle(): Promise<{ css: string; tokens: ThemeTokens }> {
  let document: unknown = null;
  const { isEnabled } = await draftMode();
  if (isEnabled) {
    try {
      const draft = await odooFetch<{ draft: unknown }>(
        '/api/v1/composer/theme', { forwardSession: true });
      document = draft.draft;
    } catch {
      document = null; // fall through to published below
    }
  }
  if (document == null) {
    try {
      const published = await odooFetch<{ tokens: unknown }>(
        '/api/v1/theme', { tags: ['theme'], revalidate: 3600 });
      document = published.tokens;
    } catch {
      // Odoo unreachable and no cached copy: fall back to DEFAULT_THEME rather
      // than 500 every dynamic page during an ERP incident. globals.css also
      // ships the default palette, so an empty <style> still renders.
      document = null; // parseTheme(null) -> DEFAULT_THEME
    }
  }
  const tokens = parseTheme(document);
  return { css: themeCss(tokens), tokens };
}
