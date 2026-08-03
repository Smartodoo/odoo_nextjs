'use client';

import { useEffect } from 'react';

/**
 * The draft render's half of the canvas editor (spec 2026-08-03).
 *
 * Mounted ONLY on the draft branch of the page route, and ACTIVE only when
 * the page is framed by the composer (same-origin check on every message,
 * both directions). It turns the rendered page into the editing surface:
 *
 *  - hovering a block shows an outline; clicking it posts {type:'select'}
 *    so the composer expands that block's card;
 *  - elements carrying data-editable become plain-text contentEditable and
 *    post {type:'text', id, prop, value} as the editor types — the DOM the
 *    author is typing in IS the preview, which is what makes it WYSIWYG;
 *  - link clicks are suppressed while framed, so clicking a CTA selects
 *    its block instead of navigating the canvas away.
 *
 * This NEVER widens the write path: text lands in the composer's state and
 * is saved through the normal draft PUT, where utils/blocks.py remains the
 * only validation authority. `contenteditable="plaintext-only"` plus a
 * paste-as-text fallback keeps markup out of scalar string props.
 */

const STYLE = `
  [data-block-id] { position: relative; }
  [data-block-id]:hover { outline: 2px solid rgba(59,130,246,.55); outline-offset: -2px; }
  [data-block-id][data-canvas-selected] { outline: 2px solid rgb(59,130,246); outline-offset: -2px; }
  [data-editable] { cursor: text; }
  [data-editable]:hover { outline: 1px dashed rgba(59,130,246,.7); outline-offset: 2px; }
  [data-editable]:focus { outline: 2px solid rgb(59,130,246); outline-offset: 2px; }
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

    const blockIdOf = (node: EventTarget | null): string | null =>
      node instanceof Element
        ? node.closest('[data-block-id]')?.getAttribute('data-block-id') ?? null
        : null;

    const select = (id: string) => {
      document
        .querySelectorAll('[data-canvas-selected]')
        .forEach((element) => element.removeAttribute('data-canvas-selected'));
      document
        .querySelector(`[data-block-id="${CSS.escape(id)}"]`)
        ?.setAttribute('data-canvas-selected', '');
      post({ type: 'select', id });
    };

    const onClick = (event: MouseEvent) => {
      const id = blockIdOf(event.target);
      // Never navigate the canvas: a CTA click means "edit this block".
      if (event.target instanceof Element && event.target.closest('a')) {
        event.preventDefault();
      }
      if (id) select(id);
    };

    // Scalar text props become editable in place. plaintext-only is not
    // universal, so belt-and-braces: strip markup from pastes ourselves.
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

    // Single-line props: Enter would insert a newline the validators keep as
    // a literal; blur instead, matching how a form field behaves.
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

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== targetOrigin) return;
      const data = event.data as { source?: string; type?: string; id?: string };
      if (data?.source !== 'composer' || !data.id) return;
      if (data.type === 'scroll') {
        document
          .querySelector(`[data-block-id="${CSS.escape(data.id)}"]`)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    };

    document.addEventListener('click', onClick, true);
    document.addEventListener('input', onInput, true);
    document.addEventListener('paste', onPaste, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('message', onMessage);
    post({ type: 'ready' });

    return () => {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('paste', onPaste, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('message', onMessage);
      style.remove();
    };
  }, []);

  return null;
}
