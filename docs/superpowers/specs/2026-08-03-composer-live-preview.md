# Composer live preview pane

**Date:** 2026-08-03 · **Status:** shipped with this commit

## Goal

True WYSIWYG in the composer without a parallel renderer: a side pane that
renders the **saved draft through the production page route** — same block
components, same theme variables, same Zod fail-closed parsing — so what
the editor sees is what publish will ship, by construction.

## Design

- The pane is an `<iframe>` whose src is `/api/draft/enable?token=…` — the
  SAME gate as the open-in-tab preview: HMAC-signed expiring token minted
  by Odoo's editor-only endpoint, plus a live editor re-check with the
  caller's session. No new ungated render path exists.
- The one-shot token opens the pane; **refresh-on-save rides the
  draft-mode COOKIE**, which outlives the token — `save()` and `publish()`
  just reload the frame.
- **Scroll sync** is direct same-origin DOM access (no postMessage):
  expanding a block card scrolls the frame to `[data-block-id]`.
  `renderBlocks` gained an `anchors` option that wraps each block in a
  layout-neutral div — used ONLY by the draft branch of `app/[[...slug]]`,
  so the public DOM is unchanged.
- The pane updates on SAVE, not on keystroke (stated in its microcopy):
  the draft endpoint is the source of truth and the editor never renders
  content Odoo has not validated.

## The bug it flushed out (kept fixed)

`/api/draft/enable` used `NextResponse.redirect(new URL(dest, request.url))`,
and under `next start` `request.url` carries the CONFIGURED hostname
(`localhost`) — not the Host the browser used. A browser on `127.0.0.1`
(or any proxy alias) was redirected to a different origin where neither
the Odoo session nor the just-set draft cookie exists, and the preview
silently showed the PUBLISHED page while claiming to be a draft preview.
The route now answers a **relative** `Location`; `SAFE_SLUG` already
guarantees the value cannot be protocol-relative. The e2e asserts the
amber `draft-preview` banner inside the frame, which fails if this
regresses.

## Verification

e2e (`composer.spec.ts`): opens the pane, asserts the draft banner renders
inside the frame, edits the hero title, saves, and asserts the marker
appears in the frame via the production Hero component; closes the pane.
The suite pins `website_api.preview_secret` to the Next server's
`PREVIEW_SECRET` and restores it after. 18 e2e green, no Python changes.
