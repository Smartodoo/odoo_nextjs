import { draftMode } from 'next/headers';

import { odooFetch } from '@/lib/odoo';
import { parseTheme, resolveCssVariables, type ThemeTokens } from '@/lib/theme';

/**
 * Fetches the theme and returns the CSS-variable declarations for <html>.
 *
 * Published path: ISR-cached, tagged 'theme' — the tag a publish enqueues
 * through the outbox, so every page (this fetch is part of all of them)
 * purges on a theme publish.
 *
 * Draft Mode: the editor preview session sees the DRAFT tokens, no-store,
 * with the session forwarded so @require_editor authorises it. Errors fall
 * back to the published theme — a broken draft must not break preview
 * navigation, and parseTheme already fails closed beneath that.
 */
export async function themeStyle(): Promise<{ style: Record<string, string>; tokens: ThemeTokens }> {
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
      // Odoo unreachable and no cached copy: render the DEFAULT theme rather
      // than 500 every dynamic page (cart, account) during an ERP incident.
      // ISR pages are unaffected - their page fetch throws first, so the
      // revalidation aborts and the stale copy keeps serving.
      document = null; // parseTheme(null) -> DEFAULT_THEME
    }
  }
  const tokens = parseTheme(document);
  return { style: resolveCssVariables(tokens), tokens };
}
