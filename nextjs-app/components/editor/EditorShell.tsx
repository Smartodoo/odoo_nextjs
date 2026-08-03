'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiCallError, apiCall, primeCsrf } from '@/lib/api';
import { isBlockType, type Block as BlockWire, type BlockType, type PageContent } from '@/lib/blocks';
import { getDraft, mintPreviewToken, publishPage, saveDraft } from '@/lib/composer';
import { useHydrated } from '@/lib/useHydrated';

import CustomizePanel from './CustomizePanel';
import SnippetPalette from './SnippetPalette';
import ThemeTab from './ThemeTab';
import { createBlock, newBlockId, toEditorBlocks, type EditorBlock } from './defaults';
import { PRESETS, type Preset } from './presets';

type Status = 'loading' | 'ready' | 'denied' | 'error';
type Notice = { kind: 'info' | 'error'; text: string } | null;
type Tab = 'blocks' | 'customize' | 'theme';

type PageMeta = {
  name: string;
  published_version: number;
  is_published: boolean;
  draft_updated_at: string | null;
};

/**
 * The composer (design v2, 2026-08-03): canvas-first, Odoo-builder style.
 *
 * The draft page renders in an iframe through the REAL page route and IS the
 * editing surface (DraftCanvasBridge). The dark right sidebar holds three
 * tabs — Blocks (drag/click tiles), Customize (selected block's form) and
 * Theme. STRUCTURAL edits (insert, move, remove) autosave immediately so the
 * canvas — which renders the SAVED draft — reflects them at once; text edits
 * are live in the canvas DOM already and save on Save. Publish stays a
 * separate, explicit act.
 *
 * Authorization is NOT re-derived here (a 401/403 renders the denied screen)
 * and nothing here validates content — `utils/blocks.py` remains the only
 * authority; a rejected save surfaces Odoo's 422 message verbatim.
 */
export default function EditorShell({ slug }: { slug: string }) {
  const hydrated = useHydrated();
  const [status, setStatus] = useState<Status>('loading');
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [blocks, setBlocks] = useState<EditorBlock[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [canvasError, setCanvasError] = useState(false);
  const [tab, setTab] = useState<Tab>('blocks');
  const [mobile, setMobile] = useState(false);
  const previewFrame = useRef<HTMLIFrameElement | null>(null);
  const autoOpened = useRef(false);

  // Undo/redo: snapshots of the blocks array. Text/form typing coalesces one
  // entry per (block, prop) run so a sentence is one undo step, not thirty.
  const past = useRef<EditorBlock[][]>([]);
  const future = useRef<EditorBlock[][]>([]);
  const lastEditKey = useRef<string | null>(null);
  // Mirrored into state because render must not read refs (button disabling).
  const [historySizes, setHistorySizes] = useState({ past: 0, future: 0 });

  const syncHistory = useCallback(() => {
    setHistorySizes({ past: past.current.length, future: future.current.length });
  }, []);

  const pushHistory = useCallback((snapshot: EditorBlock[], editKey: string | null = null) => {
    if (editKey && editKey === lastEditKey.current) return;
    lastEditKey.current = editKey;
    past.current.push(snapshot);
    if (past.current.length > 50) past.current.shift();
    future.current = [];
    syncHistory();
  }, [syncHistory]);

  const refreshPreview = useCallback(() => {
    try {
      previewFrame.current?.contentWindow?.location.reload();
    } catch {
      // Same-origin by construction; a not-yet-loaded frame just skips.
    }
  }, []);

  const notifyCanvasDragEnd = useCallback(() => {
    try {
      previewFrame.current?.contentWindow?.postMessage(
        { source: 'composer', type: 'dragend' }, window.location.origin);
    } catch {
      // Frame mid-navigation — nothing to clear.
    }
  }, []);

  const scrollPreviewTo = useCallback((id: string) => {
    try {
      previewFrame.current?.contentWindow?.document
        ?.querySelector(`[data-block-id="${CSS.escape(id)}"]`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {
      // Frame mid-navigation — nothing to sync against.
    }
  }, []);

  // -- draft load ----------------------------------------------------------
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
        // 401 = no session, 403 = signed in without the editor group. Both
        // render the same dead end rather than an editor that 422s on save.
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

  // -- canvas --------------------------------------------------------------
  const openCanvas = useCallback(async () => {
    await primeCsrf();
    const { token } = await mintPreviewToken(slug);
    // One-shot: the enable route consumes the token and leaves the draft-mode
    // cookie behind, which is what save-refreshes ride on.
    setPreviewSrc(`/api/draft/enable?token=${encodeURIComponent(token)}`);
    setCanvasError(false);
  }, [slug]);

  // Canvas-first, like Odoo's builder: the page IS the editor. A failure
  // (e.g. preview secret unset) shows a retry panel instead of the canvas.
  useEffect(() => {
    if (status !== 'ready' || autoOpened.current) return;
    autoOpened.current = true;
    openCanvas().catch(() => setCanvasError(true));
  }, [openCanvas, status]);

  // -- persistence ---------------------------------------------------------
  const content = useCallback(
    (): PageContent => ({ schema_version: 1, blocks }),
    [blocks],
  );

  /** Structural ops autosave from inside state updaters, where the closure's
   *  `blocks` is stale — so persistence always takes the NEXT array. */
  const persist = useCallback(
    async (next: EditorBlock[], okText = 'Draft saved.') => {
      setBusy(true);
      setNotice(null);
      try {
        await primeCsrf();
        const saved = await saveDraft(slug, { schema_version: 1, blocks: next });
        setMeta((current) =>
          current ? { ...current, draft_updated_at: saved.draft_updated_at } : current,
        );
        setDirty(false);
        setNotice({ kind: 'info', text: okText });
        refreshPreview();
        return true;
      } catch (error) {
        if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
          setStatus('denied');
          return false;
        }
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : 'Could not save this draft.',
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refreshPreview, slug],
  );

  /** LIVE-ONLY model (user decision 2026-08-03): Save persists the working
   *  copy AND makes it live in one act — Odoo's semantics. The draft row
   *  still exists underneath (the canvas renders it, structural edits
   *  autosave it), but the author never manages two versions. */
  const save = useCallback(async () => {
    const ok = await persist(blocks, 'Saving…');
    if (!ok) return false;
    setBusy(true);
    try {
      const result = await publishPage(slug);
      setMeta((current) =>
        current
          ? { ...current, published_version: result.published_version, is_published: true }
          : current,
      );
      setNotice({ kind: 'info', text: `Saved — v${result.published_version} live` });
      return true;
    } catch (error) {
      if (error instanceof ApiCallError && (error.status === 401 || error.status === 403)) {
        setStatus('denied');
        return false;
      }
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not save this page.',
      });
      return false;
    } finally {
      setBusy(false);
    }
  }, [blocks, persist, slug]);

  /** Discard reverts to the LIVE version (Odoo semantics), not to the last
   *  autosaved working copy. A never-saved page reverts to empty. */
  const discard = useCallback(async () => {
    setBusy(true);
    setNotice(null);
    try {
      let liveBlocks: EditorBlock[] = [];
      try {
        const live = await apiCall<{ blocks: BlockWire[] }>(
          `/api/v1/pages/${encodeURIComponent(slug)}`);
        liveBlocks = toEditorBlocks(live.blocks);
      } catch (error) {
        // 404 = never went live; discarding means an empty page.
        if (!(error instanceof ApiCallError && error.status === 404)) throw error;
      }
      pushHistory(blocks);
      setBlocks(liveBlocks);
      setDirty(false);
      setExpandedId(null);
      // Persist the reverted copy so the canvas (saved draft) matches.
      await persist(liveBlocks, 'Reverted to the live version.');
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not revert this page.',
      });
    } finally {
      setBusy(false);
    }
  }, [blocks, persist, pushHistory, slug]);

  const openTabPreview = useCallback(async () => {
    setBusy(true);
    try {
      await primeCsrf();
      const { token } = await mintPreviewToken(slug);
      window.open(`/api/draft/enable?token=${encodeURIComponent(token)}`, '_blank', 'noopener');
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : 'Could not open a preview.',
      });
    } finally {
      setBusy(false);
    }
  }, [slug]);

  // -- block mutations -----------------------------------------------------
  /** Structural change: snapshot for undo, apply, autosave — so the canvas
   *  (which renders the SAVED draft) shows the change immediately. */
  const applyStructural = useCallback(
    (mutate: (current: EditorBlock[]) => EditorBlock[], selectId?: string | null) => {
      setBlocks((current) => {
        const next = mutate(current);
        if (next === current) return current;
        pushHistory(current);
        void persist(next);
        if (selectId !== undefined) setExpandedId(selectId);
        return next;
      });
    },
    [persist, pushHistory],
  );

  const insertBlocks = useCallback(
    (inserted: EditorBlock[], beforeId: string | null | 'after-selection') => {
      if (!inserted.length) return;
      applyStructural((current) => {
        if (beforeId === 'after-selection') {
          const at = expandedId ? current.findIndex((block) => block.id === expandedId) : -1;
          return at < 0
            ? [...current, ...inserted]
            : [...current.slice(0, at + 1), ...inserted, ...current.slice(at + 1)];
        }
        const at = beforeId ? current.findIndex((block) => block.id === beforeId) : -1;
        return at < 0
          ? [...current, ...inserted]
          : [...current.slice(0, at), ...inserted, ...current.slice(at)];
      }, inserted[0].id);
      setTab('customize');
      // The freshly inserted block is where the author's eye should land.
      setTimeout(() => scrollPreviewTo(inserted[0].id), 600);
    },
    [applyStructural, expandedId, scrollPreviewTo],
  );

  const addBlock = useCallback(
    (type: BlockType) => insertBlocks([createBlock(type)], 'after-selection'),
    [insertBlocks],
  );

  const presetBlocks = useCallback((preset: Preset): EditorBlock[] =>
    preset.blocks.map((block) => ({
      id: newBlockId(),
      type: block.type as string,
      // Fresh deep copy per insert: the props forms edit nested objects, and
      // sharing structure with the module-level preset would leak edits.
      props: structuredClone(block.props),
    })), []);

  const addPreset = useCallback(
    (preset: Preset) => insertBlocks(presetBlocks(preset), 'after-selection'),
    [insertBlocks, presetBlocks],
  );

  const moveBlock = useCallback(
    (id: string, delta: -1 | 1) => {
      applyStructural((current) => {
        const from = current.findIndex((block) => block.id === id);
        const to = from + delta;
        if (from < 0 || to < 0 || to >= current.length) return current;
        const next = [...current];
        const [moved] = next.splice(from, 1);
        next.splice(to, 0, moved);
        return next;
      });
    },
    [applyStructural],
  );

  const moveBefore = useCallback(
    (id: string, beforeId: string | null) => {
      applyStructural((current) => {
        const from = current.findIndex((block) => block.id === id);
        if (from < 0) return current;
        const without = current.filter((block) => block.id !== id);
        const at = beforeId ? without.findIndex((block) => block.id === beforeId) : -1;
        const next = at < 0
          ? [...without, current[from]]
          : [...without.slice(0, at), current[from], ...without.slice(at)];
        // A no-op move (dropped back onto its own slot) must not save.
        return next.every((block, index) => block === current[index]) ? current : next;
      });
    },
    [applyStructural],
  );

  const removeBlock = useCallback(
    (id: string) => {
      applyStructural(
        (current) => current.filter((block) => block.id !== id),
        expandedId === id ? null : undefined,
      );
    },
    [applyStructural, expandedId],
  );

  const setProps = useCallback(
    (id: string, props: Record<string, unknown>) => {
      setBlocks((current) => {
        pushHistory(current, `form:${id}`);
        return current.map((block) => (block.id === id ? { ...block, props } : block));
      });
      setDirty(true);
    },
    [pushHistory],
  );

  const undo = useCallback(() => {
    const previous = past.current.pop();
    if (!previous) return;
    lastEditKey.current = null;
    setBlocks((current) => {
      future.current.push(current);
      return previous;
    });
    syncHistory();
    void persist(previous, 'Undone.');
  }, [persist, syncHistory]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    lastEditKey.current = null;
    setBlocks((current) => {
      past.current.push(current);
      return next;
    });
    syncHistory();
    void persist(next, 'Redone.');
  }, [persist, syncHistory]);

  // -- canvas -> composer messages ----------------------------------------
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as {
        source?: string; type?: string; id?: string; prop?: string; value?: string;
        payload?: unknown; beforeId?: unknown; delta?: unknown;
      };
      if (data?.source !== 'draft-canvas') return;
      const beforeId = typeof data.beforeId === 'string' ? data.beforeId : null;

      if (data.type === 'select' && data.id) {
        setExpandedId(data.id);
        setTab('customize');
      }
      if (data.type === 'insert' && data.payload) {
        const payload = data.payload as { kind?: string; type?: string; key?: string };
        const inserted =
          payload.kind === 'block' && payload.type && isBlockType(payload.type)
            ? [createBlock(payload.type)]
            : payload.kind === 'preset'
              ? (() => {
                  const preset = PRESETS.find((candidate) => candidate.key === payload.key);
                  return preset ? presetBlocks(preset) : [];
                })()
              : [];
        insertBlocks(inserted, beforeId);
      }
      if (data.type === 'move' && data.id) moveBefore(data.id, beforeId);
      if (data.type === 'moveStep' && data.id && (data.delta === 1 || data.delta === -1)) {
        moveBlock(data.id, data.delta);
      }
      if (data.type === 'remove' && data.id) removeBlock(data.id);
      if (data.type === 'text' && data.id && data.prop && typeof data.value === 'string') {
        const { id, prop, value } = data;
        setBlocks((current) => {
          pushHistory(current, `text:${id}:${prop}`);
          return current.map((block) =>
            block.id === id ? { ...block, props: { ...block.props, [prop]: value } } : block,
          );
        });
        setDirty(true);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [insertBlocks, moveBefore, moveBlock, presetBlocks, pushHistory, removeBlock]);

  // -- screens -------------------------------------------------------------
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
  const selectedIndex = blocks.findIndex((block) => block.id === expandedId);
  const selected = selectedIndex >= 0 ? blocks[selectedIndex] : null;

  return (
    <main className="flex h-[calc(100vh-57px)]" data-testid="editor-shell">
      {/* -------- canvas -------- */}
      <div className="flex flex-1 items-stretch justify-center overflow-hidden bg-neutral-900">
        {previewSrc ? (
          <iframe
            ref={previewFrame}
            src={previewSrc}
            title="Page canvas"
            data-testid="editor-preview-frame"
            className={`h-full border-0 bg-white transition-all ${mobile ? 'w-[390px]' : 'w-full'}`}
          />
        ) : (
          <div className="m-auto max-w-sm text-center text-sm text-neutral-400">
            {canvasError ? (
              <>
                <p data-testid="canvas-error">The canvas could not open (draft preview unavailable).</p>
                <button
                  type="button"
                  className="mt-4 rounded-full border border-neutral-600 px-4 py-2 text-neutral-200"
                  onClick={() => openCanvas().catch(() => setCanvasError(true))}
                >
                  Retry
                </button>
              </>
            ) : (
              <p>Opening the page…</p>
            )}
          </div>
        )}
      </div>

      {/* -------- sidebar -------- */}
      <aside className="composer-dark flex w-[340px] shrink-0 flex-col">
        <div className="flex items-center gap-3 px-3 py-2" style={{ background: '#141217' }}>
          <button type="button" className="composer-topbtn" title="Undo" data-testid="editor-undo"
            disabled={disabled || historySizes.past === 0} onClick={undo}>↺</button>
          <button type="button" className="composer-topbtn" title="Redo" data-testid="editor-redo"
            disabled={disabled || historySizes.future === 0} onClick={redo}>↻</button>
          <span className="flex-1" />
          <button type="button" className="composer-topbtn" title="Mobile preview" data-testid="editor-mobile"
            onClick={() => setMobile((current) => !current)}
            style={mobile ? { color: '#fff' } : undefined}>▯</button>
          <button type="button" className="composer-ghostbtn" data-testid="editor-discard"
            disabled={disabled} onClick={discard}>Discard</button>
          <button type="button" className="composer-save" data-testid="editor-save"
            disabled={disabled} onClick={save}>Save</button>
        </div>

        <div className="flex items-center gap-2 px-3 py-1.5 text-[11px]" style={{ color: 'var(--cx-mut)', background: '#141217' }}>
          <Link href="/editor" prefetch={false} data-testid="editor-back" className="hover:underline">← Pages</Link>
          <span className="truncate">· /{slug}</span>
          <span data-testid="editor-count">· {blocks.length} blocks</span>
          <span data-testid="editor-version" className="truncate">
            · {meta?.is_published ? `v${meta.published_version} live` : 'not live yet'}
          </span>
          {dirty && (
            <span
              data-testid="editor-dirty"
              aria-label="Unsaved changes"
              className="ml-auto inline-block h-2 w-2 shrink-0 rounded-full bg-amber-400"
            />
          )}
          <button type="button" className="composer-topbtn !text-[11px]" data-testid="editor-preview"
            disabled={disabled} onClick={openTabPreview} title="Open the draft in a new tab">
            Open in tab
          </button>
        </div>

        {notice && (
          <p
            role={notice.kind === 'error' ? 'alert' : 'status'}
            data-testid={notice.kind === 'error' ? 'editor-error' : 'editor-message'}
            className="px-3 py-1.5 text-[12px]"
            style={{ color: notice.kind === 'error' ? '#f87171' : '#6ee7b7', background: '#141217' }}
          >
            {notice.text}
          </p>
        )}

        <div className="grid grid-cols-3" style={{ borderBottom: '1px solid var(--cx-line)' }}>
          {(['blocks', 'customize', 'theme'] as const).map((name) => (
            <button
              key={name}
              type="button"
              className="composer-tab"
              data-on={tab === name}
              data-testid={`tab-${name}`}
              onClick={() => setTab(name)}
            >
              {name.toUpperCase()}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-3 pb-6 pt-2">
          {tab === 'blocks' && (
            <SnippetPalette
              onInsertBlock={addBlock}
              onInsertPreset={addPreset}
              onDragEnd={notifyCanvasDragEnd}
              disabled={disabled}
            />
          )}
          {tab === 'customize' && (
            <CustomizePanel
              block={selected}
              index={selectedIndex}
              count={blocks.length}
              disabled={disabled}
              onChange={(props) => selected && setProps(selected.id, props)}
              onMove={(delta) => selected && moveBlock(selected.id, delta)}
              onRemove={() => selected && removeBlock(selected.id)}
            />
          )}
          {tab === 'theme' && <ThemeTab onSaved={refreshPreview} />}
        </div>
      </aside>
    </main>
  );
}
