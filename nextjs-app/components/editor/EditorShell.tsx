'use client';

import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import type { BlockType, PageContent } from '@/lib/blocks';
import { getDraft, mintPreviewToken, publishPage, saveDraft } from '@/lib/composer';
import { useHydrated } from '@/lib/useHydrated';

import BlockCard from './BlockCard';
import BlockPalette from './BlockPalette';
import BlockPropsForm from './BlockPropsForm';
import PresetPalette from './PresetPalette';
import { createBlock, newBlockId, toEditorBlocks, type EditorBlock } from './defaults';
import type { Preset } from './presets';

type Status = 'loading' | 'ready' | 'denied' | 'error';
type Notice = { kind: 'info' | 'error'; text: string } | null;

type PageMeta = {
  name: string;
  published_version: number;
  is_published: boolean;
  draft_updated_at: string | null;
};

/**
 * The composer.
 *
 * Authorization is NOT re-derived here. The editor group is enforced by
 * `@require_editor` on every composer route; this component only reflects the
 * answer — a 401 or 403 from the draft read becomes the `denied` screen. There
 * is no pre-flight identity call and no client-side group check, because either
 * would be a second opinion about access that Odoo has already given.
 *
 * Likewise nothing here validates content. `utils/blocks.py::validate_content`
 * decides; a rejected save surfaces Odoo's own 422 message verbatim so the
 * author sees the real reason instead of a paraphrase that can drift.
 */
export default function EditorShell({ slug }: { slug: string }) {
  // Pre-hydration clicks are dropped, so every mutating control is gated on
  // mount — the same contract as the storefront islands.
  const hydrated = useHydrated();
  const [status, setStatus] = useState<Status>('loading');
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [blocks, setBlocks] = useState<EditorBlock[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  // The live preview pane (spec 2026-08-03): an iframe rendering the REAL
  // draft route through the production block components. `null` = closed;
  // the src is /api/draft/enable, which verifies the token, re-checks the
  // editor group against Odoo, sets the draft cookie and redirects to the
  // page — the same gate the open-in-tab preview walks.
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const previewFrame = useRef<HTMLIFrameElement | null>(null);

  /** Reload the pane so it shows what was just saved. The draft-mode COOKIE
   *  outlives the one-shot token, so a plain reload re-renders the draft. */
  const refreshPreview = useCallback(() => {
    try {
      previewFrame.current?.contentWindow?.location.reload();
    } catch {
      // Same-origin by construction; a not-yet-loaded frame just skips.
    }
  }, []);

  /** Scroll the pane to a block's anchor (renderBlocks anchor mode). */
  const scrollPreviewTo = useCallback((id: string) => {
    try {
      previewFrame.current?.contentWindow?.document
        ?.querySelector(`[data-block-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      // Frame mid-navigation — nothing to sync against.
    }
  }, []);

  // Canvas -> composer messages (DraftCanvasBridge): a click on the page
  // selects the block's card; typing on the page edits the block's props.
  // Same-origin is checked on every message — the pane only ever frames our
  // own draft route, so anything else is noise to drop.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        source?: string; type?: string; id?: string; prop?: string; value?: string;
      };
      if (data?.source !== 'draft-canvas') return;
      if (data.type === 'select' && data.id) {
        setExpandedId(data.id);
        document
          .querySelector(`[data-testid="block-card"][data-block-id="${CSS.escape(data.id)}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      if (data.type === 'text' && data.id && data.prop && typeof data.value === 'string') {
        const { id, prop, value } = data;
        setBlocks((current) =>
          current.map((block) =>
            block.id === id ? { ...block, props: { ...block.props, [prop]: value } } : block,
          ),
        );
        setDirty(true);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const sensors = useSensors(
    // A small activation distance: without it every click on a card's buttons
    // starts a drag and the button never fires.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    let cancelled = false;
    getDraft(slug)
      .then((payload) => {
        if (cancelled) return;
        setMeta({
          name: payload.name,
          published_version: payload.published_version,
          is_published: payload.is_published,
          draft_updated_at: payload.draft_updated_at,
        });
        setBlocks(toEditorBlocks(payload.draft?.blocks));
        setStatus('ready');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        // 401 = no session, 403 = signed in without the editor group. Both are
        // "you cannot edit this", and both must render the same dead end
        // rather than an empty editor that 422s on every save.
        if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
          setStatus('denied');
          return;
        }
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : 'Could not load this page.',
        });
        setStatus('error');
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const move = useCallback(
    (index: number, delta: -1 | 1) => {
      const target = index + delta;
      setBlocks((current) => {
        if (target < 0 || target >= current.length) return current;
        return arrayMove(current, index, target);
      });
      setDirty(true);
      setNotice(null);
    },
    [],
  );

  const onDragEnd = useCallback((event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setBlocks((current) => {
      const from = current.findIndex((block) => block.id === active.id);
      const to = current.findIndex((block) => block.id === over.id);
      if (from < 0 || to < 0) return current;
      return arrayMove(current, from, to);
    });
    setDirty(true);
    setNotice(null);
  }, []);

  /** Insert after the selected block — canvas semantics; append otherwise. */
  const insertAt = useCallback(
    (current: EditorBlock[], inserted: EditorBlock[]) => {
      const at = expandedId ? current.findIndex((block) => block.id === expandedId) : -1;
      if (at < 0) return [...current, ...inserted];
      return [...current.slice(0, at + 1), ...inserted, ...current.slice(at + 1)];
    },
    [expandedId],
  );

  const addBlock = useCallback(
    (type: BlockType) => {
      const block = createBlock(type);
      setBlocks((current) => insertAt(current, [block]));
      setExpandedId(block.id);
      setDirty(true);
      setNotice(null);
    },
    [insertAt],
  );

  const addPreset = useCallback((preset: Preset) => {
    // Ids are minted HERE, per insert — a preset used twice must not collide.
    const inserted = preset.blocks.map((block) => ({
      id: newBlockId(),
      type: block.type as string,
      // A fresh deep copy per insert: the props forms edit objects in the
      // arrays, and sharing structure with the module-level preset would
      // leak one page's edits into the next insert.
      props: structuredClone(block.props),
    }));
    setBlocks((current) => insertAt(current, inserted));
    setExpandedId(inserted[0]?.id ?? null);
    setDirty(true);
    setNotice(null);
  }, [insertAt]);

  const removeBlock = useCallback((id: string) => {
    setBlocks((current) => current.filter((block) => block.id !== id));
    setExpandedId((current) => (current === id ? null : current));
    setDirty(true);
    setNotice(null);
  }, []);

  const setProps = useCallback((id: string, props: Record<string, unknown>) => {
    // A NEW props object every time (BlockPropsForm never mutates in place),
    // so dirty-tracking stays a single flag instead of a deep comparison.
    setBlocks((current) =>
      current.map((block) => (block.id === id ? { ...block, props } : block)),
    );
    setDirty(true);
  }, []);

  const content = useCallback(
    (): PageContent => ({ schema_version: 1, blocks }),
    [blocks],
  );

  /** Shared failure path: an expired session mid-edit still lands on `denied`. */
  const report = useCallback((error: unknown, fallback: string) => {
    if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
      setStatus('denied');
      return;
    }
    setNotice({
      kind: 'error',
      text: error instanceof Error ? error.message : fallback,
    });
  }, []);

  const save = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      await primeCsrf();
      const saved = await saveDraft(slug, content());
      setMeta((current) =>
        current ? { ...current, draft_updated_at: saved.draft_updated_at } : current,
      );
      setDirty(false);
      setNotice({ kind: 'info', text: 'Draft saved.' });
      refreshPreview();
      return true;
    } catch (error) {
      report(error, 'Could not save this draft.');
      return false;
    } finally {
      setBusy(false);
    }
  }, [content, refreshPreview, report, slug]);

  const publish = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      await primeCsrf();
      // Publish copies the DRAFT ROW, not this component's state, so an
      // unsaved edit would publish the previous draft. Save first, always.
      if (dirty) {
        const saved = await saveDraft(slug, content());
        setMeta((current) =>
          current ? { ...current, draft_updated_at: saved.draft_updated_at } : current,
        );
        setDirty(false);
      }
      const result = await publishPage(slug);
      setMeta((current) =>
        current
          ? { ...current, published_version: result.published_version, is_published: true }
          : current,
      );
      setNotice({ kind: 'info', text: `v${result.published_version} live` });
      refreshPreview();
    } catch (error) {
      report(error, 'Could not publish this page.');
    } finally {
      setBusy(false);
    }
  }, [content, dirty, refreshPreview, report, slug]);

  const preview = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      await primeCsrf();
      const { token } = await mintPreviewToken(slug);
      // The token goes to OUR route, which verifies the signature and re-checks
      // the editor group against Odoo before enabling Draft Mode.
      window.open(`/api/draft/enable?token=${encodeURIComponent(token)}`, '_blank', 'noopener');
    } catch (error) {
      report(error, 'Could not open a preview.');
    } finally {
      setBusy(false);
    }
  }, [report, slug]);

  const toggleLivePreview = useCallback(async () => {
    if (previewSrc) {
      setPreviewSrc(null);
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await primeCsrf();
      const { token } = await mintPreviewToken(slug);
      // One-shot: the enable route consumes the token and leaves the
      // draft-mode cookie behind, which is what save-refreshes ride on.
      setPreviewSrc(`/api/draft/enable?token=${encodeURIComponent(token)}`);
    } catch (error) {
      report(error, 'Could not open the live preview.');
    } finally {
      setBusy(false);
    }
  }, [previewSrc, report, slug]);

  if (status === 'loading') {
    return (
      <main className="mx-auto w-full max-w-3xl px-4 py-16" data-testid="editor-loading">
        <p className="text-sm text-neutral-500">Loading draft…</p>
      </main>
    );
  }

  if (status === 'denied') {
    return (
      <main className="mx-auto w-full max-w-lg px-4 py-16" data-testid="editor-denied">
        <h1 className="text-xl font-semibold">Editor access required</h1>
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
          Sign in with an editor account to compose this page.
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

  if (status === 'error') {
    return (
      <main className="mx-auto w-full max-w-lg px-4 py-16">
        <h1 className="text-xl font-semibold">Could not open the editor</h1>
        <p role="alert" data-testid="editor-error" className="mt-2 text-sm text-red-700 dark:text-red-400">
          {notice?.text ?? 'Unknown error.'}
        </p>
      </main>
    );
  }

  const disabled = !hydrated || busy;

  return (
    <main
      className={`mx-auto w-full px-4 py-6 ${previewSrc ? 'max-w-none' : 'max-w-6xl'}`}
      data-testid="editor-shell"
    >
      <div className="sticky top-[57px] z-30 -mx-4 mb-6 border-b border-neutral-200 bg-white/90 px-4 py-3 backdrop-blur dark:border-neutral-800 dark:bg-neutral-950/90">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 truncate text-base font-semibold">
              {meta?.name ?? slug}
              {dirty && (
                <span
                  data-testid="editor-dirty"
                  aria-label="Unsaved changes"
                  className="inline-block h-2 w-2 rounded-full bg-amber-500"
                />
              )}
            </h1>
            <p className="truncate text-xs text-neutral-500 dark:text-neutral-400">
              /{slug} · {blocks.length} blocks ·{' '}
              <span data-testid="editor-version">
                {meta?.is_published ? `v${meta.published_version} published` : 'never published'}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={save}
              disabled={disabled || !dirty}
              data-testid="editor-save"
              className="rounded-full bg-neutral-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              Save draft
            </button>
            <button
              type="button"
              onClick={publish}
              disabled={disabled}
              data-testid="editor-publish"
              className="rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium transition hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              Publish
            </button>
            <button
              type="button"
              onClick={preview}
              disabled={disabled}
              data-testid="editor-preview"
              className="rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium transition hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              Preview
            </button>
            <button
              type="button"
              onClick={toggleLivePreview}
              disabled={disabled}
              data-testid="editor-live-preview"
              className="rounded-full border border-neutral-300 px-4 py-2 text-sm font-medium transition hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-800"
            >
              {previewSrc ? 'Close preview' : 'Live preview'}
            </button>
          </div>
        </div>
        {notice && (
          <p
            role={notice.kind === 'error' ? 'alert' : 'status'}
            data-testid={notice.kind === 'error' ? 'editor-error' : 'editor-message'}
            className={`mt-2 text-sm ${
              notice.kind === 'error'
                ? 'text-red-700 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            }`}
          >
            {notice.text}
          </p>
        )}
      </div>

      {/* Odoo-builder layout when the canvas is open: the PAGE fills the
          left, and ONE right sidebar holds the block bar — cards (with the
          Edit forms expanding in place), palette and presets. Closed, the
          original two-column list + palette layout returns. */}
      <div
        className={`grid gap-6 ${
          previewSrc ? 'lg:grid-cols-[minmax(0,1fr)_24rem]' : 'lg:grid-cols-[1fr_16rem]'
        }`}
      >
        {previewSrc && (
          <div className="hidden lg:block">
            <iframe
              ref={previewFrame}
              src={previewSrc}
              title="Draft preview"
              data-testid="editor-preview-frame"
              className="sticky top-32 h-[calc(100vh-9.5rem)] w-full rounded-xl border border-neutral-200 bg-white dark:border-neutral-800"
            />
          </div>
        )}

        <div
          className={
            previewSrc
              ? 'lg:sticky lg:top-32 lg:max-h-[calc(100vh-9.5rem)] lg:self-start lg:overflow-y-auto lg:pr-1'
              : 'contents'
          }
        >
          <div>
            {blocks.length === 0 ? (
              <p
                className="rounded-xl border border-dashed border-neutral-300 p-8 text-center text-sm text-neutral-500 dark:border-neutral-700"
                data-testid="editor-empty"
              >
                This page has no blocks yet. Add one from the palette.
              </p>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
                <SortableContext
                  items={blocks.map((block) => block.id)}
                  strategy={verticalListSortingStrategy}
                >
                  <ul className="space-y-3">
                    {blocks.map((block, index) => (
                      <BlockCard
                        key={block.id}
                        block={block}
                        index={index}
                        count={blocks.length}
                        expanded={expandedId === block.id}
                        disabled={disabled}
                        onToggle={() => {
                          setExpandedId((current) => (current === block.id ? null : block.id));
                          if (expandedId !== block.id) scrollPreviewTo(block.id);
                        }}
                        onMove={(delta) => move(index, delta)}
                        onRemove={() => removeBlock(block.id)}
                      >
                        <BlockPropsForm
                          block={block}
                          onChange={(props) => setProps(block.id, props)}
                        />
                      </BlockCard>
                    ))}
                  </ul>
                </SortableContext>
              </DndContext>
            )}
          </div>

          <aside className={previewSrc ? 'mt-4' : 'lg:sticky lg:top-32 lg:self-start'}>
            <BlockPalette onAdd={addBlock} disabled={disabled} />
            <PresetPalette onInsert={addPreset} disabled={disabled} />
            <p className="mt-3 text-xs text-neutral-500 dark:text-neutral-400">
              {meta?.draft_updated_at
                ? `Draft last saved ${meta.draft_updated_at} UTC`
                : 'Draft never saved'}
            </p>
          </aside>
        </div>
      </div>
    </main>
  );
}
