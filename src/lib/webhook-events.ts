/**
 * CALL-REGIME-WEBHOOK-LAYER-W1 (2026-05-29): webhook event detection.
 *
 * Turns a freshly-recorded call row (BUY/SELL insert into `signals`) into
 * deliverable webhook events, fans them out to matching active subscriptions,
 * and enqueues idempotent deliveries. Called fire-and-forget from
 * performance-db.recordSignal() behind WEBHOOK_DELIVERY_ENABLED.
 *
 * Scope (Mr.1/Cowork-ratified 2026-05-29): the post-insert hook is sufficient.
 * A 30-day prod probe found RANGING rows are ~32% of all calls (8,270 in 7d),
 * so BUY/SELL calls fire frequently enough in hostile regimes that transitions
 * INTO RANGING are caught promptly — no standalone regime poller needed this
 * wave. (VOLATILE is never emitted by `classifyRegimeLabel` in
 * src/tools/get-trade-call.ts — the 3-label classifier that writes the
 * `signals.regime` column THIS lane reads — so the detectable regimes here are
 * TRENDING_UP / TRENDING_DOWN / RANGING. That says nothing about the OTHER
 * classifier: `classifyRegime` in src/tools/get-market-regime.ts is 4-label and
 * DOES emit VOLATILE on the polling path, above volatilityRatio > 0.03, with a
 * live `case 'VOLATILE':` arm in generateSuggestion — so the public four-state
 * documentation is CORRECT. Qualified 2026-09-08 by
 * OPS-FORBIDDEN-PHRASE-ENUMERATION-AND-WEBHOOKS-DOC-W1 CH4: unqualified, "the
 * classifier" reads as an estate-wide claim, and a queued follow-up wave was
 * filed on exactly that misreading. Reachability is pinned by
 * tests/unit/get-market-regime-volatile-reachability.test.ts.) HOLD calls never reach
 * recordSignal (they go to hold_counts), so HOLD trade_call events are a
 * documented follow-up, not this wave.
 *
 * MUST NOT: perform HTTP (that is webhook-delivery.ts); mutate `signals`.
 */
import { dbQuery, REGIME_RULE_VERSION } from './performance-db.js';
import {
  listActiveSubscriptions,
  enqueueDelivery,
  type WebhookSubscription,
  type WebhookEventType,
  type SignalWebhookEventData,
} from './webhooks-store.js';
import { getTopCoinSet, type ScanExchangeId } from './trade-call-scanner.js';
import { COIN_NAMES_SINCE, coinNamesOnceRead, type CoinNames } from './coin-name-edge.js';
import type { ExchangeId } from '../types.js';

export interface SignalRecordedParams {
  coin: string;
  signal: string;        // verdict: BUY | SELL | HOLD
  confidence: number;
  timeframe: string;
  exchange: string;
  priceAtSignal: number;
  signalHash: string | null;
  regime: string | null;
  createdAt: number;     // epoch seconds
}

export interface DetectedEvent {
  type: WebhookEventType;
  eventId: string;
  // Detection only ever produces per-signal events (trade_call | regime_shift);
  // scan_digest is produced by the CH2 cadence scheduler, never by detectEvents.
  data: SignalWebhookEventData;
}

const DEFAULT_REGIME_COOLDOWN_SEC = 3600;

/** Parse a positive-int env with default-deny on NaN/≤0 (CLAUDE.md default-deny). */
function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Most recent regime for (coin, timeframe, exchange) from a row OTHER than the
 * one just inserted (excluded by its unique signal_hash). Returns null when
 * there is no prior row or its regime is null.
 *
 * ── The version filter IS the cutover mechanism (SIGNAL-REGIME-LABEL-RULE-FIX-W1-V2) ──
 * The label rule changed on 2026-08-07. Comparing a NEW-rule label against an OLD-rule
 * stored one would have fired a spurious `regime_shift` for every tuple whose label moved —
 * measured, 29,252 distinct (coin, timeframe, exchange) tuples carry a regime, and delivery
 * is ENABLED with a live subscriber. An internal refactor must not manufacture 29k events
 * that a customer cannot distinguish from a market-wide move.
 *
 * Restricting the baseline to rows of the SAME `regime_rule_version` re-seeds each tuple
 * exactly once, silently: the FIRST v2 evaluation finds no prior v2 row, so `prior` is null
 * and the caller emits nothing; the SECOND finds the first and behaves normally. It is
 * per-tuple and SELF-EXPIRING — there is no global blackout window (which only delays the
 * storm to the moment it lifts) and no runtime toggle (which is how a webhook rail goes
 * quietly dark when someone forgets to flip it back).
 *
 * It also makes the comparison correct in general, not just across this one cutover: two
 * labels produced by two different rules were never comparable, and a delta across two
 * instruments is not a delta.
 */
async function getPreviousRegime(
  coin: string,
  timeframe: string,
  exchange: string,
  excludeSignalHash: string | null,
): Promise<string | null> {
  const rows = await dbQuery<{ regime: string | null }>(
    `SELECT regime FROM signals
       WHERE coin = ? AND timeframe = ? AND exchange = ?
         AND (signal_hash IS NULL OR signal_hash <> ?)
         AND regime_rule_version = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    [coin, timeframe, exchange, excludeSignalHash ?? '__none__', REGIME_RULE_VERSION],
  );
  if (rows.length === 0) return null;
  return rows[0].regime ?? null;
}

/**
 * Per-(coin,tf,exchange) debounce: true if a regime_shift delivery for this
 * tuple was enqueued within `cooldownSec`. Uses the delivery ledger as the
 * cooldown state (no extra table); only meaningful when subscribers exist.
 */
async function regimeShiftInCooldown(
  coin: string,
  timeframe: string,
  exchange: string,
  cooldownSec: number,
): Promise<boolean> {
  const since = Math.floor(Date.now() / 1000) - cooldownSec;
  const prefix = `regime:${coin}:${timeframe}:${exchange}:%`;
  const rows = await dbQuery<{ one: number }>(
    `SELECT 1 AS one FROM webhook_deliveries
       WHERE event_type = 'regime_shift' AND event_id LIKE ? AND created_at >= ?
       LIMIT 1`,
    [prefix, since],
  );
  return rows.length > 0;
}

/** Build the allow-listed event-data snapshot (no forbidden Phase-E keys). */
function buildEventData(
  type: 'trade_call' | 'regime_shift',
  p: SignalRecordedParams,
  priorRegime: string | null,
): SignalWebhookEventData {
  return {
    type,
    coin: p.coin,
    timeframe: p.timeframe,
    exchange: p.exchange,
    call: p.signal,
    confidence: p.confidence,
    regime: p.regime,
    ...(type === 'regime_shift' ? { prior_regime: priorRegime } : {}),
    price_at_call: p.priceAtSignal,
    signal_hash: p.signalHash,
    created_at: p.createdAt,
  };
}

/** Detect the events implied by a just-recorded call row. */
export async function detectEvents(p: SignalRecordedParams): Promise<DetectedEvent[]> {
  const events: DetectedEvent[] = [];

  // trade_call: BUY/SELL only. HOLD never reaches recordSignal (hold_counts).
  if (p.signal === 'BUY' || p.signal === 'SELL') {
    if (p.signalHash) {
      events.push({
        type: 'trade_call',
        eventId: `call:${p.signalHash}`,
        data: buildEventData('trade_call', p, null),
      });
    }
  }

  // regime_shift: previous non-null regime for the tuple differs from this one.
  if (p.regime) {
    const prior = await getPreviousRegime(p.coin, p.timeframe, p.exchange, p.signalHash);
    if (prior && prior !== p.regime) {
      const cooldownSec = envInt('WEBHOOK_REGIME_COOLDOWN_SEC', DEFAULT_REGIME_COOLDOWN_SEC);
      const debounced = await regimeShiftInCooldown(p.coin, p.timeframe, p.exchange, cooldownSec);
      if (!debounced) {
        events.push({
          type: 'regime_shift',
          eventId: `regime:${p.coin}:${p.timeframe}:${p.exchange}:${p.createdAt}`,
          data: buildEventData('regime_shift', p, prior),
        });
      }
    }
  }

  return events;
}

// SCAN-TRADE-CALLS-W1 C4: a `top:N` asset token (N=1..100) matches any coin in
// the event venue's current top-N-by-OI set. Canonical lowercase form, validated
// at POST time (webhook-api.ts).
const TOP_TOKEN_RE = /^top:([1-9][0-9]?|100)$/;
const PROMOTED_VENUES: ReadonlySet<string> = new Set(['HL', 'BINANCE', 'BYBIT', 'OKX', 'BITGET']);

/**
 * Does a subscription want this event (type + asset/timeframe/min_confidence)?
 *
 * `topSets` (pre-resolved once per event by onSignalRecorded — D1, keeps this a
 * sync hot-path predicate, no await per subscription) maps each `top:N` token's
 * N to the event venue's top-N coin set. A token matches when the event coin is
 * in its set; an unresolved token (shadow-venue event, or a universe fetch that
 * failed) never matches (fail-quiet). Plain coin entries keep exact-match
 * semantics — with no tokens + no topSets this is byte-identical to before.
 *
 * A PLAIN ENTRY MEANS WHAT IT MEANT WHEN IT WAS SAVED, for a customer can't edit
 * a subscription (OPS-COIN-NAMES-W4). Saved before our answers carried usual
 * names, it is a key and matches by being equal to the call's. Saved since, it is
 * text as typed into a tool: it matches the contract `names` finds for it on the
 * call's exchange. `CAT` on Bitget is Caterpillar in the first and the coin in
 * the second. Without `names`, or while they have no date, every entry is a key.
 */
export function subscriptionMatches(
  sub: WebhookSubscription,
  ev: DetectedEvent,
  topSets?: ReadonlyMap<number, ReadonlySet<string>>,
  names?: CoinNames,
): boolean {
  if (!sub.events.includes(ev.type)) return false;
  if (sub.assets && sub.assets.length > 0) {
    const typedNames = COIN_NAMES_SINCE !== null && sub.created_at >= COIN_NAMES_SINCE ? names : undefined;
    const assetMatch = sub.assets.some((entry) => {
      const m = TOP_TOKEN_RE.exec(entry);
      if (m) {
        const set = topSets?.get(Number(m[1]));
        return set ? set.has(ev.data.coin) : false;
      }
      return typedNames ? typedNames.means(ev.data.exchange as ExchangeId, entry, ev.data.coin) : entry === ev.data.coin;
    });
    if (!assetMatch) return false;
  }
  if (sub.timeframes && sub.timeframes.length > 0 && !sub.timeframes.includes(ev.data.timeframe)) return false;
  if (sub.min_confidence != null) {
    const conf = ev.data.confidence;
    if (conf == null || conf < sub.min_confidence) return false;
  }
  return true;
}

/**
 * Pre-resolve every distinct `top:N` token referenced by the active
 * subscriptions into the event venue's top-N coin set — ONCE per event, so the
 * sync matcher needs no awaits. Shadow-venue events resolve nothing (no token
 * ever matches them). A universe-fetch failure is swallowed (that token stays
 * unresolved → non-matching; NO delivery storm, NO alert).
 */
async function resolveTopSetsForEvent(
  ev: DetectedEvent,
  subs: WebhookSubscription[],
): Promise<Map<number, Set<string>>> {
  const resolved = new Map<number, Set<string>>();
  if (!PROMOTED_VENUES.has(ev.data.exchange)) return resolved; // shadow venue → tokens never match
  const ns = new Set<number>();
  for (const sub of subs) {
    if (!sub.assets) continue;
    for (const entry of sub.assets) {
      const m = TOP_TOKEN_RE.exec(entry);
      if (m) ns.add(Number(m[1]));
    }
  }
  for (const n of ns) {
    try {
      const coins = await getTopCoinSet(ev.data.exchange as ScanExchangeId, n);
      resolved.set(n, new Set(coins));
    } catch (err) {
      console.debug(
        `[webhook-events] top:${n} resolve failed for ${ev.data.exchange}:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return resolved;
}

/**
 * Post-insert entry point (fire-and-forget from recordSignal). Detects events,
 * fans out to matching active subscriptions, and idempotently enqueues
 * deliveries. Never throws — logs and swallows so a webhook failure can never
 * affect a signal write.
 *
 * The usual name goes into the queue with the event, because the payload is made
 * again on every try. A contract without one is not sent: its code says nothing
 * to a customer, and may be another contract's name. Right after a start an event
 * waits here until the names are read. If that read fails, a code is not sent, and
 * every other event goes out under its key, as before the names.
 */
export async function onSignalRecorded(p: SignalRecordedParams): Promise<void> {
  if (process.env.WEBHOOK_DELIVERY_ENABLED !== 'true') return; // double-guard
  try {
    const events = await detectEvents(p);
    if (events.length === 0) return;

    const subs = await listActiveSubscriptions();
    if (subs.length === 0) return;

    const names = await coinNamesOnceRead();
    const name = names.nameOf(p.exchange as ExchangeId, p.coin);
    if (name === null) {
      console.warn(`[webhook-events] ${p.exchange} ${JSON.stringify(p.coin)} has no usual name, nothing queued`);
      return;
    }

    for (const ev of events) {
      // D1: resolve top:N sets once per event so the matcher stays sync.
      const topSets = await resolveTopSetsForEvent(ev, subs);
      for (const sub of subs) {
        if (!subscriptionMatches(sub, ev, topSets, names)) continue;
        await enqueueDelivery({
          subscriptionId: sub.id,
          eventId: ev.eventId,
          eventType: ev.type,
          eventData: names.on ? { ...ev.data, name } : ev.data,
        });
      }
    }
  } catch (err) {
    console.error('[webhook-events] onSignalRecorded error:', err instanceof Error ? err.message : err);
  }
}
