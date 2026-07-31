'use client';

import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useEffect } from 'react';

/**
 * D-4.2: ONE rich-text field per block, StarterKit only.
 *
 * The installed StarterKit is v3, which BUNDLES Link and Underline (v2 did
 * not), so editor rich text can contain anchors. That is fine: the server
 * sanitizer is the boundary — Odoo's `html_sanitize` (via `utils/blocks.py`,
 * strip_style + strip_classes + sanitize_form) rewrites a `javascript:` href to
 * an empty one and strips script/style/iframe/form and every on* handler. Do
 * NOT add extensions beyond StarterKit: anything the sanitizer strips on write
 * would silently vanish the moment the draft is saved, and the author would
 * watch their formatting disappear with no error anywhere.
 *
 * `content` seeds the editor once; re-seeding on every render would move the
 * caret to the document end on each keystroke. The effect below re-seeds ONLY
 * when `value` and the editor's own HTML have genuinely diverged — which never
 * happens while typing (onUpdate sets the parent to exactly `getHTML()`), but
 * does happen when a list item is reordered underneath a mounted editor. That
 * case is not theoretical: `ListField` keys items by index, so moving an FAQ
 * row swaps the value under a live instance and, without this, the author would
 * edit one answer while saving it into another.
 */
export default function TiptapField({
  value,
  onChange,
  label,
  name,
}: {
  value: string;
  onChange: (html: string) => void;
  label: string;
  name: string;
}) {
  const editor = useEditor({
    extensions: [StarterKit],
    content: value,
    // SSR-safe: Next still server-renders client components, and rendering the
    // ProseMirror DOM there produces a hydration mismatch.
    immediatelyRender: false,
    onUpdate: ({ editor: instance }) => onChange(instance.getHTML()),
  });

  useEffect(() => {
    // `emitUpdate: false` — re-seeding is not an author edit, and emitting one
    // would call onChange, re-render the parent and loop.
    if (editor && value !== editor.getHTML()) {
      editor.commands.setContent(value, { emitUpdate: false });
    }
  }, [editor, value]);

  return (
    <div className="text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <div
        data-testid={`field-${name}`}
        className="rounded-lg border border-neutral-300 p-3 dark:border-neutral-700 [&_.ProseMirror]:min-h-24 [&_.ProseMirror]:outline-none [&_.ProseMirror_p]:mb-2"
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
