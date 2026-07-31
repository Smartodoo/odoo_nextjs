/**
 * Renders HTML that Odoo already sanitized on WRITE (utils/blocks.py runs
 * `html_sanitize` with the strictest profile: no attributes, no inline style,
 * no classes, no forms). This is the ONLY `dangerouslySetInnerHTML` sink for
 * composer content in the app — keeping it single means the sanitization
 * argument has exactly one place to be true.
 *
 * Never feed this anything that did not come out of the pages/blog API.
 * There is no client-side sanitizer here on purpose: a second, weaker
 * sanitizer would only create a second, weaker answer to the same question.
 */
export default function Prose({ html, className = '' }: { html: string; className?: string }) {
  if (!html) return null;
  return (
    <div
      className={`prose-basic ${className}`.trim()}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
