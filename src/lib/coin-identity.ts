/**
 * coin-identity.ts — OPS-AUDIT-REMEDIATION-HIGH-W3 CH2 (SEC-02). ONE definition of "a coin".
 *
 * THE BUG CLASS. Every coin/asset parameter was `z.string().max(N)` with no charset, and the error path
 * logs the raw input as `request_log.asset`. An anonymous `get_market_regime` call with an
 * `<img src onerror=…>` coin therefore became a stored asset, ranked into `/analytics` topAssets and
 * ran in the admin `/dashboard` (vault audits/SECURITY-AUDIT-MONTHLY-W3, verdict V2).
 *
 * THE GENERATOR. `COIN_RE` is the only coin identity. It is derived from what the system actually
 * serves, never from an example regex:
 *   - the 14 adapter `TRADFI_ALIASES` tables (keys and venue-side values, max length 9, venue values
 *     include lowercase `xpt` / `cl`);
 *   - Hyperliquid universe names, which are mixed-case (`kPEPE`);
 *   - equity tickers with a class suffix (`BRK.B`, `BRK-B`);
 *   - R0.4: every asset of 30 days of successful production calls (614) matches `^[A-Z0-9]{1,13}$`.
 * A leading alphanumeric, then up to 31 more of alphanumerics, `.` and `-`. It refuses `<`, `>`, `"`,
 * `'`, backticks and whitespace, so no value it admits can open a tag, end an attribute or break a
 * line in a log.
 *
 * WHO CONSUMES IT. Every coin/asset parameter's zod schema (`.regex(COIN_RE)`, which the SDK serves as
 * JSON-Schema `pattern`), every Bazaar REST twin's `pattern` (the REST validator compiles that schema),
 * and the request_log writer (`assetForLog`), which stores a non-coin as the fixed token
 * `INVALID_ASSET` — a value that renders as text and never as markup.
 */

/** The one coin identity. Keep in step with tests/unit/coin-identity.test.ts (AC 2.2). */
export const COIN_RE = /^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/;

/** `COIN_RE` as a JSON-Schema `pattern` (the same string the SDK serves for `.regex(COIN_RE)`). */
export const COIN_PATTERN: string = COIN_RE.source;

/** What request_log stores in place of an asset that is not a coin identity. */
export const INVALID_ASSET = '<invalid>';

/** True when `value` is a coin identity. */
export function isCoinIdentity(value: unknown): value is string {
  return typeof value === 'string' && COIN_RE.test(value);
}

/**
 * The `request_log.asset` value for a logged call: nothing stays nothing (`null`, as the writer stored
 * an absent or empty asset before), a coin identity is stored as given, anything else is `INVALID_ASSET`.
 */
export function assetForLog(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return isCoinIdentity(value) ? value : INVALID_ASSET;
}
