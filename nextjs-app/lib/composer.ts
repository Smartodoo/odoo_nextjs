'use client';

import { apiCall } from '@/lib/api';
import type { PageContent } from '@/lib/blocks';
import { parseTheme, type ThemeTokens } from '@/lib/theme';

/**
 * Typed client for the editor-only endpoints
 * (`odoo-addon/website_api/controllers/composer.py` + `media.py`).
 *
 * Everything rides the shared `apiCall`, so every call carries the CSRF
 * double-submit header, `no-store` and `same-origin` — these routes are
 * session-bound and editor-gated, and a cached response would be a draft
 * leaking to whoever asks next.
 *
 * There is deliberately NO client-side content validation anywhere in this
 * module. `utils/blocks.py::validate_content` is the authority on what a valid
 * page is; a second, weaker validator here would either reject content Odoo
 * accepts or accept content it rejects, and both drift silently. The editor
 * sends what the author built and surfaces Odoo's 422 message verbatim.
 */

export type DraftPayload = {
  slug: string;
  name: string;
  draft: PageContent;
  draft_updated_at: string | null;
  published_version: number;
  is_published: boolean;
};

export type MediaItem = {
  id: number;
  name: string;
  mimetype: string;
  checksum: string;
  url: string;
};

const draftPath = (slug: string) => `/api/v1/pages/${encodeURIComponent(slug)}/draft`;

export const getDraft = (slug: string) => apiCall<DraftPayload>(draftPath(slug));

export const saveDraft = (slug: string, draft: PageContent) =>
  apiCall<{ slug: string; draft_updated_at: string }>(draftPath(slug), {
    method: 'PUT',
    body: JSON.stringify(draft),
  });

export const publishPage = (slug: string) =>
  apiCall<{ slug: string; published_version: number }>(
    `/api/v1/pages/${encodeURIComponent(slug)}/publish`,
    { method: 'POST' },
  );

export type PageListItem = {
  slug: string;
  name: string;
  is_published: boolean;
  published_version: number;
  draft_updated_at: string | null;
};

export const listPages = () =>
  apiCall<{ items: PageListItem[] }>('/api/v1/composer/pages');

export const createPage = (name: string, slug: string) =>
  apiCall<{ slug: string; name: string }>('/api/v1/composer/pages', {
    method: 'POST',
    body: JSON.stringify({ name, slug }),
  });

export const mintPreviewToken = (slug: string) =>
  apiCall<{ slug: string; token: string; expires_at: number }>(
    `/api/v1/pages/${encodeURIComponent(slug)}/preview-token`,
    { method: 'POST' },
  );

export const listMedia = () =>
  apiCall<{ items: MediaItem[]; next_cursor: number | null }>('/api/v1/media');

export const deleteMedia = (id: number) =>
  apiCall<{ deleted: number }>(`/api/v1/media/${id}`, { method: 'DELETE' });

export function uploadMedia(file: File): Promise<MediaItem> {
  const body = new FormData();
  body.append('file', file);
  // No Content-Type: `apiCall` detects the FormData and lets the browser set
  // multipart/form-data with its own boundary.
  return apiCall<MediaItem>('/api/v1/media', { method: 'POST', body });
}

export type ThemePreset = { name: string; tokens: ThemeTokens };

export async function getComposerTheme(): Promise<{
  draft: ThemeTokens;
  published: ThemeTokens;
  version: number;
  presets: ThemePreset[];
}> {
  // Every payload rides through parseTheme, which fails closed to
  // DEFAULT_THEME — the same read-side contract the public layout uses.
  const data = await apiCall<{
    draft: unknown;
    published: unknown;
    version: number;
    presets: { name: string; tokens: unknown }[];
  }>('/api/v1/composer/theme');
  return {
    draft: parseTheme(data.draft),
    published: parseTheme(data.published),
    version: data.version,
    presets: data.presets.map((preset) => ({
      name: preset.name,
      tokens: parseTheme(preset.tokens),
    })),
  };
}

export const putComposerTheme = (tokens: ThemeTokens) =>
  apiCall('/api/v1/composer/theme', {
    method: 'PUT',
    body: JSON.stringify({ tokens }),
  });

export const publishComposerTheme = () =>
  apiCall<{ version: number }>('/api/v1/composer/theme/publish', {
    method: 'POST',
    body: '{}',
  });
