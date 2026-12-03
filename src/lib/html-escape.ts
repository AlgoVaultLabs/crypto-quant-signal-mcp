/**
 * html-escape.ts — OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-02, SEC-07). THE one HTML escaper of src/**.
 *
 * THE BUG CLASS. Six function-rendered pages built HTML by string concatenation, each with its own idea
 * of escaping: `/dashboard` had `escSlug` (which DELETED `<>&` rather than escaping them) and none at all
 * on `renderAssets`, the funnel page had an `esc` that left `>` and quotes alone, the subscribers page a
 * third, the referral page a fourth — and `/track-record` none. 151 interpolations reached `innerHTML`
 * (vault audits/OPS-AUDIT-REMEDIATION-HIGH-W3/evidence.md § CH2 probes).
 *
 * THE GENERATOR. One table and one pattern define the escape. `escapeHtml` is the server function;
 * `ESCAPE_HTML_CLIENT_SRC` is the same function as client source, BUILT from the same table and pattern
 * (never retyped), injected once into each page script that renders data. The pages this wave owns
 * define no escaper of their own; two server-side files outside it still carry a private `escapeHtml`
 * (`src/lib/client-setup.ts:37`, `src/lib/off-origin-redirect.ts:52`). `scripts/check-landing-escaping.mjs`
 * refuses any other escaper NAME on an HTML sink, but it trusts the name `escapeHtml` wherever it is
 * defined; refusing a second definition is OPS-AUDIT-REMEDIATION-LOW-W{NEXT} (review 4 F4).
 *
 * SEMANTICS. `&`, `<`, `>`, `"` and `'` become entities, so the result is inert in element text AND in a
 * quoted attribute value. `null` and `undefined` render as the empty string; every other value as
 * `String(value)`. Escaping changes the representation only: for any value, the text a browser shows
 * for `escapeHtml(v)` is `String(v)` (tests/unit/function-rendered-escaping.test.ts pins both halves).
 * It is NOT a URL or JavaScript-string encoder: an `href` still needs `encodeURIComponent` on its parts,
 * and a value never goes into an inline event handler.
 */

const HTML_ESCAPES: Readonly<Record<string, string>> = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});
const HTML_ESCAPE_RE = /[&<>"']/g;

/** Escape `value` for HTML element text or a quoted attribute value. `null`/`undefined` → `''`. */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(HTML_ESCAPE_RE, (c) => HTML_ESCAPES[c] ?? c);
}

/**
 * `escapeHtml` as client-side source (ES5: one `function escapeHtml(v)` declaration), built from the SAME
 * table and pattern. Inject it ONCE at the top of a page `<script>`; it contains no backtick, no `${`,
 * no `</script` and no newline, so it is safe inside a server template literal, a string-array script and
 * an HTML script element alike.
 */
export const ESCAPE_HTML_CLIENT_SRC: string =
  `function escapeHtml(v){if(v===null||v===undefined)return '';var m=${JSON.stringify(HTML_ESCAPES)};` +
  `return String(v).replace(${String(HTML_ESCAPE_RE)},function(c){return m[c];});}`;
