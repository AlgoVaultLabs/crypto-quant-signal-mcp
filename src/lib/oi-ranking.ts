/**
 * OI Ranking — fetches top N Hyperliquid perps by notional open interest.
 * 1-hour in-memory cache to avoid hammering the HL API.
 */

import { hlInfoPost, readHlMarketListing } from './adapters/hyperliquid.js';
import { coalescedCache } from './coalesced-cache.js';

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour

interface OIAsset {
  coin: string;
  notionalOI: number;
  markPx: number;
  openInterest: number;
}

// OPS-HL-CACHE-STAMPEDE-GENERATOR-W1 C2: the success-only caches here were THE storm
// source — `getTopAssetsByOI(20)` is what every `getTradeSignal`'s `getTop20ByOI` hits
// (incl. the warmer's 42 grid scorers every ~50s), and a direct `hlInfoPost` with no
// single-flight + no negative cache meant a throttled cold cache re-hit HL on every
// call. The ranking now routes through the shared `coalescedCache`: single-flight
// collapses concurrent cold-fills to ONE HL fetch per key, a throttle is negative-cached
// (~45s jittered) instead of re-stormed, and stale is served on failure (preserving the
// prior stale-or-throw values). hlInfoPost's budget `acquire` is unchanged (once/fetch).
const NEGATIVE_TTL_MS = 45_000;

const stdRankingCache = coalescedCache<OIAsset[]>({
  load: async () => {
    const raw = await hlInfoPost<[{ universe: { name: string }[] }, { openInterest: string; markPx: string }[]]>({
      type: 'metaAndAssetCtxs',
    });
    const meta = raw[0];
    const ctxs = raw[1];
    const assets: OIAsset[] = meta.universe.map((a, i) => {
      const oi = parseFloat(ctxs[i].openInterest || '0');
      const px = parseFloat(ctxs[i].markPx || '0');
      return { coin: a.name, notionalOI: oi * px, markPx: px, openInterest: oi };
    });
    assets.sort((a, b) => b.notionalOI - a.notionalOI);
    return assets;
  },
  ttlMs: CACHE_TTL_MS,
  staleOk: true,
  negativeTtlMs: NEGATIVE_TTL_MS,
});

/** One name, one contract: a market HL's listing leaves without a name (a stock has it) is not offered under it. */
export async function getTopAssetsByOI(limit: number = 50): Promise<OIAsset[]> {
  const assets = await stdRankingCache.get('std');
  const unnamed = new Set(readHlMarketListing()?.unnamed.map((u) => u.market));
  return assets.filter((a) => !unnamed.has(a.coin)).slice(0, limit);
}

/** Test-only: clears the OI-ranking cache between cases. */
export function _resetOiRankingCache(): void {
  stdRankingCache._clear();
}

export function getTopAssetNames(assets: OIAsset[]): string[] {
  return assets.map(a => a.coin);
}
