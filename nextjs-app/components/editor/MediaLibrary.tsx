'use client';

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';

import { ApiCallError, primeCsrf } from '@/lib/api';
import { deleteMedia, listMedia, uploadMedia, type MediaItem } from '@/lib/composer';

/**
 * The media picker over `ir.attachment` (controllers/media.py).
 *
 * `onPick` hands back the id and the URL as ONE unit, copied from a single API
 * record. Both `utils/blocks.py::_image` and the Zod twin require the URL's
 * leading integer to equal `attachment_id`, because the delete-time reference
 * scan matches on the id: a page whose URL and id disagree would keep rendering
 * an image the scan believes is unreferenced, and the bytes get swept out from
 * under it. Nothing here ever constructs a `/web/image/` path by hand.
 *
 * Upload rules (5 MiB, PNG/JPEG/WebP/GIF, no SVG) are Odoo's, not this
 * component's; its 422 message is what the author sees.
 */
export default function MediaLibrary({
  onPick,
  onClose,
}: {
  onPick: (image: { attachment_id: number; url: string }) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);

  // The state writes live in the promise callbacks, not in the function body:
  // `react-hooks/set-state-in-effect` treats a synchronous setState reached
  // from an effect as a cascading render and errors on it, and an `async`
  // function whose first statement is an await still reads as synchronous to
  // the rule. Same shape as EditorShell's mount load.
  const refresh = useCallback(
    () =>
      listMedia()
        .then((payload) => {
          setItems(payload.items);
          setStatus('ready');
        })
        .catch((caught: unknown) => {
          setError(caught instanceof Error ? caught.message : 'Could not load the media library.');
          setStatus('error');
        }),
    [],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      await primeCsrf();
      await uploadMedia(file);
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Upload failed.');
    } finally {
      setBusy(false);
      // Clear the input so re-picking the SAME file still fires a change event.
      if (fileInput.current) fileInput.current.value = '';
    }
  }

  async function remove(id: number) {
    setBusy(true);
    setError('');
    try {
      await primeCsrf();
      await deleteMedia(id);
      await refresh();
    } catch (caught) {
      // 409 is the referential guard: Odoo deliberately does not name the page
      // (the scan is sudo and spans websites the caller may not read), so we
      // must not invent a name either.
      setError(
        caught instanceof ApiCallError && caught.status === 409
          ? 'In use on a page — remove it there first.'
          : caught instanceof Error
            ? caught.message
            : 'Delete failed.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Media library"
      data-testid="media-library"
    >
      <div className="flex max-h-[80vh] w-full max-w-3xl flex-col rounded-2xl bg-white p-5 shadow-xl dark:bg-neutral-900">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold">Media library</h2>
          <button
            type="button"
            onClick={onClose}
            data-testid="media-close"
            className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium dark:border-neutral-700"
          >
            Close
          </button>
        </div>

        <label className="mt-4 block text-sm">
          <span className="mb-1 block font-medium">Upload an image</span>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            disabled={busy}
            onChange={upload}
            data-testid="media-upload"
            className="block w-full text-xs file:mr-3 file:rounded-lg file:border file:border-neutral-300 file:bg-transparent file:px-3 file:py-1.5 file:text-xs file:font-medium dark:file:border-neutral-700"
          />
          <span className="mt-1 block text-xs text-neutral-500">
            PNG, JPEG, WebP or GIF, up to 5 MiB.
          </span>
        </label>

        {error && (
          <p role="alert" data-testid="media-error" className="mt-3 text-sm text-red-700 dark:text-red-400">
            {error}
          </p>
        )}

        <div className="mt-4 min-h-24 flex-1 overflow-y-auto">
          {status === 'loading' && <p className="text-sm text-neutral-500">Loading…</p>}
          {status === 'ready' && items.length === 0 && (
            <p className="text-sm text-neutral-500" data-testid="media-empty">
              Nothing here yet — upload an image to start.
            </p>
          )}
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {items.map((item) => (
              <li
                key={item.id}
                data-testid="media-item"
                data-media-id={item.id}
                className="rounded-xl border border-neutral-200 p-2 dark:border-neutral-800"
              >
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onPick({ attachment_id: item.id, url: item.url })}
                  data-testid="media-pick"
                  className="block w-full"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element -- an
                      Odoo-served /web/image path inside an editor-only modal. */}
                  <img
                    src={item.url}
                    alt={item.name}
                    className="aspect-square w-full rounded-lg object-cover"
                  />
                  <span className="mt-1 block truncate text-[11px] text-neutral-500">
                    {item.name}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => remove(item.id)}
                  data-testid="media-delete"
                  className="mt-1 w-full rounded border border-red-200 py-0.5 text-[11px] text-red-700 disabled:opacity-40 dark:border-red-900 dark:text-red-400"
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
