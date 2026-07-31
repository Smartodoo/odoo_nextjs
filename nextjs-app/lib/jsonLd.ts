/**
 * Serialize a value for embedding in a `<script type="application/ld+json">`.
 *
 * ALWAYS use this instead of a bare `JSON.stringify` for a script body.
 * `JSON.stringify` does not escape `<`, so a value containing the literal
 * text `</script>` terminates the element early and everything after it is
 * parsed as HTML — stored XSS, reachable by anyone who can name a record in
 * the Odoo backoffice. React's escaping does NOT apply here:
 * `dangerouslySetInnerHTML` is by definition raw.
 *
 * `\uXXXX` is a legal escape inside a JSON string, so the payload still
 * parses to exactly the same object — crawlers read the original text.
 *
 * U+2028/U+2029 are escaped too: they are legal *inside* a JSON string but
 * are line terminators to a JavaScript parser. The pattern is built from a
 * string rather than written as a regex literal so those two characters stay
 * visible as escapes in this source file instead of as invisible bytes.
 */
const UNSAFE_IN_SCRIPT = new RegExp('[<>&\\u2028\\u2029]', 'g');

export function jsonLdScript(value: unknown): string {
  return JSON.stringify(value).replace(
    UNSAFE_IN_SCRIPT,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
