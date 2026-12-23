/**
 * The 2026-12-23 catch-up run that paged falsely (OPS-LABEL-CAPACITY-TRUTH-W1), as measured on signal-1.
 *
 * Two earlier runs of the same night had labelled BITGET in full (2,153 of 2,153 groups). A third deploy stopped the
 * second one, the interlock launched this one with 1 minute of budget left, and it reached 3 of 15 venues.
 */
import type { VenueRunSummary, VenueService } from '../../src/scripts/backfill-directional-labels.js';

export const RUN_START_MS = Date.parse('2026-12-23T05:59:35.404Z');
export const RUN_END_MS = Date.parse('2026-12-23T06:00:36.000Z');

export const ROTATION = [
  'OKX', 'BYBIT', 'BINANCE', 'BITGET', 'KUCOIN', 'BINGX', 'WEEX', 'HTX', 'HL', 'PHEMEX', 'XT', 'WHITEBIT', 'MEXC', 'ASTER', 'GATE',
];

export const SUMMARIES: VenueRunSummary[] = [
  { venue: 'OKX', groupsDone: 1098, groupsTotal: 1098, outcome: 'complete', elapsedS: 5 },
  { venue: 'BYBIT', groupsDone: 1206, groupsTotal: 1206, outcome: 'complete', elapsedS: 50 },
  { venue: 'BINANCE', groupsDone: 4, groupsTotal: 1594, outcome: 'global-budget', elapsedS: 6 },
];

/** [due in the 24 h before the run, labelled by its end, hours since the newest labelled signal]. */
const MEASURED: Record<string, [number, number, number]> = {
  OKX: [1098, 1098, 3.4], BYBIT: [1206, 1195, 1.2], BINANCE: [1312, 1287, 2.6], BITGET: [2171, 1992, 2.5], KUCOIN: [1091, 1066, 1.4],
  BINGX: [1268, 0, 76.5], WEEX: [216, 0, 61.8], HTX: [1392, 0, 54.8], HL: [897, 29, 3.4], PHEMEX: [1206, 0, 52.5], XT: [1077, 0, 52.3],
  WHITEBIT: [396, 0, 35.1], MEXC: [1862, 0, 30.2], ASTER: [1358, 0, 27.7], GATE: [2555, 295, 3.4],
};

/** That night's labels as of `endMs`; `over` replaces a venue's `[due, labelled, ageH]`. */
export function serviceAt(endMs: number, over: Record<string, [number, number, number]> = {}): Map<string, VenueService> {
  return new Map(Object.entries({ ...MEASURED, ...over }).map(([venue, [due, labelled, ageH]]) => [
    venue, { due, labelled, newestLabelled: Math.floor(endMs / 1000 - ageH * 3600) },
  ]));
}
