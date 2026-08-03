'use client';

import { useEffect } from 'react';

/**
 * The draft render's half of the canvas editor (design v2, 2026-08-03).
 *
 * Mounted ONLY on the draft branch of the page route, ACTIVE only when the
 * page is framed by the composer; same-origin is checked on every message in
 * both directions. It turns the rendered page into the editing surface:
 *
 *  - hover outline + click-to-select (posts {select}); link clicks are
 *    suppressed — clicking a CTA means "edit this block";
 *  - Odoo-style DROP ZONES: when a composer drag enters, dashed zones are
 *    inserted at every section boundary; dropping posts {insert} with the
 *    zone's before-id. The same zones serve the ✥ handle's pointer-drag
 *    reorder, which posts {move};
 *  - selection handles (✥ drag, ↑ ↓ step, ✕ remove) rendered over the
 *    selected section, posting {moveStep}/{remove};
 *  - scalar text props (data-editable) are plain-text contentEditable and
 *    post {text} per input — the DOM being typed in IS the preview.
 *
 * None of this widens the write path: every mutation lands in the composer's
 * state and persists through the normal draft PUT, where utils/blocks.py
 * stays the only validation authority.
 */

const STYLE = `
  [data-block-id] { position: relative; }
  [data-block-id]:hover { outline: 2px solid rgba(139,124,248,.5); outline-offset: -2px; }
  [data-block-id][data-canvas-selected] { outline: 2px solid rgb(139,124,248); outline-offset: -2px; }
  [data-block-id][data-canvas-selected]::before {
    content: attr(data-canvas-label);
    position: absolute; top: 0; left: 0; z-index: 30;
    background: rgb(139,124,248); color: #fff;
    font: 700 10px/1 system-ui, sans-serif; letter-spacing: .08em;
    padding: 4px 9px; border-radius: 0 0 7px 0;
  }
  .cx-handles {
    position: absolute; top: 8px; right: 8px; z-index: 40;
    display: flex; gap: 6px;
  }
  .cx-handle {
    width: 30px; height: 30px; border: 0; border-radius: 7px;
    background: #fff; color: #333; font: 600 13px/1 system-ui, sans-serif;
    display: flex; align-items: center; justify-content: center;
    box-shadow: 0 3px 10px rgba(0,0,0,.35); cursor: pointer;
  }
  .cx-handle[data-role='drag'] { cursor: grab; }
  .cx-handle[data-role='remove'] { color: #dc2626; }
  [data-editable] { cursor: text; }
  [data-editable]:hover { outline: 1px dashed rgba(139,124,248,.7); outline-offset: 2px; }
  [data-editable]:focus { outline: 2px solid rgb(139,124,248); outline-offset: 2px; }
  .cx-zone {
    height: 48px; margin: 6px 18px; border: 2px dashed rgba(139,124,248,.75);
    border-radius: 10px; background: rgba(139,124,248,.08);
    display: flex; align-items: center; justify-content: center;
    color: rgba(139,124,248,.9); font: 600 12px/1 system-ui, sans-serif;
    letter-spacing: .04em; transition: background .12s, height .12s;
  }
  .cx-zone.cx-hot { background: rgba(139,124,248,.28); height: 64px; color: #fff; }
`;

export default function DraftCanvasBridge() {
  useEffect(() => {
    // Not framed => a plain tab preview; leave the page inert.
    if (window.parent === window) return;
    const targetOrigin = window.location.origin;

    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);

    const post = (message: Record<string, unknown>) =>
      window.parent.postMessage({ source: 'draft-canvas', ...message }, targetOrigin);

    const sections = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-block-id]'));

    const blockIdOf = (node: EventTarget | null): string | null =>
      node instanceof Element
        ? node.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null
        : null;

    // ---- drop zones (shared by sidebar drags and the ✥ reorder drag) ----
    let zonesUp = false;

    const clearZones = () => {
      document.querySelectorAll('.cx-zone').forEach((zone) => zone.remove());
      zonesUp = false;
    };

    /** Insert one dashed zone before every section + one at the end —
     *  Odoo's model: zones appear once per drag, so geometry stays stable
     *  under the cursor (a moving indicator re-flows and flickers). */
    const buildZones = (label: string) => {
      if (zonesUp) return;
      zonesUp = true;
      const makeZone = (beforeId: string | null) => {
        const zone = document.createElement('div');
        zone.className = 'cx-zone';
        zone.textContent = label;
        if (beforeId) zone.dataset.beforeId = beforeId;
        return zone;
      };
      const all = sections();
      all.forEach((section) => {
        section.parentElement?.insertBefore(
          makeZone(section.dataset.blockId ?? null), section);
      });
      const last = all.at(-1);
      if (last) last.parentElement?.append(makeZone(null));
      else document.querySelector('main')?.append(makeZone(null));
    };

    const zoneAt = (x: number, y: number): HTMLElement | null => {
      const hit = document.elementFromPoint(x, y);
      return hit instanceof Element ? hit.closest<HTMLElement>('.cx-zone') : null;
    };

    const heat = (zone: HTMLElement | null) => {
      document.querySelectorAll('.cx-zone.cx-hot').forEach((z) => z.classList.remove('cx-hot'));
      zone?.classList.add('cx-hot');
    };

    // ---- HTML5 drag from the composer sidebar ---------------------------
    const isComposerDrag = (event: DragEvent) =>
      event.dataTransfer?.types.includes('application/x-composer') ?? false;

    const onDragEnter = (event: DragEvent) => {
      if (!isComposerDrag(event)) return;
      buildZones('Drop here');
    };

    const onDragOver = (event: DragEvent) => {
      if (!isComposerDrag(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'copy';
      heat(zoneAt(event.clientX, event.clientY));
    };

    const onDrop = (event: DragEvent) => {
      if (!isComposerDrag(event)) return;
      event.preventDefault();
      const zone = zoneAt(event.clientX, event.clientY);
      try {
        const payload = JSON.parse(event.dataTransfer!.getData('application/x-composer'));
        if (zone) post({ type: 'insert', payload, beforeId: zone.dataset.beforeId ?? null });
      } catch {
        // Malformed foreign payload — ignore.
      }
      clearZones();
    };

    // ---- selection + handles -------------------------------------------
    const labelOf = (element: HTMLElement) =>
      (element.dataset.blockType ?? 'section').replace(/_/g, ' ').toUpperCase();

    const renderHandles = (host: HTMLElement, id: string) => {
      document.querySelectorAll('.cx-handles').forEach((bar) => bar.remove());
      const bar = document.createElement('div');
      bar.className = 'cx-handles';
      const make = (
        role: string, text: string, title: string, onClick?: () => void,
      ) => {
        const button = document.createElement('button');
        button.className = 'cx-handle';
        button.dataset.role = role;
        button.type = 'button';
        button.title = title;
        button.textContent = text;
        if (onClick) button.addEventListener('click', (event) => {
          event.stopPropagation();
          onClick();
        });
        bar.append(button);
        return button;
      };

      const dragButton = make('drag', '✥', 'Drag to reorder');
      make('up', '↑', 'Move up', () => post({ type: 'moveStep', id, delta: -1 }));
      make('down', '↓', 'Move down', () => post({ type: 'moveStep', id, delta: 1 }));
      make('remove', '✕', 'Remove block', () => post({ type: 'remove', id }));

      // ✥: pointer-based reorder over the same zones the sidebar drags use.
      dragButton.addEventListener('pointerdown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        dragButton.setPointerCapture(event.pointerId);
        buildZones('Move here');
        const onMove = (moveEvent: PointerEvent) =>
          heat(zoneAt(moveEvent.clientX, moveEvent.clientY));
        const onUp = (upEvent: PointerEvent) => {
          const zone = zoneAt(upEvent.clientX, upEvent.clientY);
          if (zone) post({ type: 'move', id, beforeId: zone.dataset.beforeId ?? null });
          clearZones();
          dragButton.removeEventListener('pointermove', onMove);
          dragButton.removeEventListener('pointerup', onUp);
        };
        dragButton.addEventListener('pointermove', onMove);
        dragButton.addEventListener('pointerup', onUp);
      });

      host.append(bar);
    };

    const select = (id: string, notify = true) => {
      document.querySelectorAll('[data-canvas-selected]').forEach((element) => {
        element.removeAttribute('data-canvas-selected');
      });
      const host = document.querySelector<HTMLElement>(
        `[data-block-id="${CSS.escape(id)}"]`);
      if (!host) return;
      host.setAttribute('data-canvas-selected', '');
      host.setAttribute('data-canvas-label', labelOf(host));
      renderHandles(host, id);
      if (notify) post({ type: 'select', id });
    };

    const onClick = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.cx-handles')) return;
      const id = blockIdOf(event.target);
      // Never navigate the canvas: a CTA click means "edit this block".
      if (event.target instanceof Element && event.target.closest('a')) {
        event.preventDefault();
      }
      if (id) select(id);
    };

    // ---- inline text editing -------------------------------------------
    const editables = document.querySelectorAll<HTMLElement>('[data-block-id] [data-editable]');
    editables.forEach((element) => {
      element.setAttribute('contenteditable', 'plaintext-only');
      if (!element.isContentEditable) element.setAttribute('contenteditable', 'true');
      element.setAttribute('spellcheck', 'false');
    });

    const onInput = (event: Event) => {
      const element = event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-editable]')
        : null;
      const id = blockIdOf(element);
      const prop = element?.getAttribute('data-editable');
      if (element && id && prop) {
        post({ type: 'text', id, prop, value: element.innerText });
      }
    };

    const onPaste = (event: ClipboardEvent) => {
      const element = event.target instanceof HTMLElement
        ? event.target.closest('[data-editable]')
        : null;
      if (!element) return;
      event.preventDefault();
      const text = event.clipboardData?.getData('text/plain') ?? '';
      // execCommand is deprecated but still the one API that inserts at the
      // caret inside contentEditable across browsers.
      document.execCommand('insertText', false, text);
    };

    // Single-line props: Enter would store a literal newline; blur instead.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Enter') return;
      const element = event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-editable]')
        : null;
      if (element) {
        event.preventDefault();
        element.blur();
      }
    };

    // ---- composer -> canvas messages -----------------------------------
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== targetOrigin) return;
      const data = event.data as { source?: string; type?: string; id?: string };
      if (data?.source !== 'composer') return;
      if (data.type === 'scroll' && data.id) {
        document
          .querySelector(`[data-block-id="${CSS.escape(data.id)}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      if (data.type === 'dragend') clearZones();
    };

    document.addEventListener('dragenter', onDragEnter);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('drop', onDrop);
    document.addEventListener('click', onClick, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('paste', onPaste, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('message', onMessage);
    post({ type: 'ready' });

    return () => {
      document.removeEventListener('dragenter', onDragEnter);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('drop', onDrop);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('paste', onPaste, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('message', onMessage);
      clearZones();
      document.querySelectorAll('.cx-handles').forEach((bar) => bar.remove());
      style.remove();
    };
  }, []);

  return null;
}
