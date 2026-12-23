/**
 * scan-name-reach.ts — OPS-VENUE-NAME-REACH-W1, OPS-ASSET-CLASS-TOTALITY-W4. Does a name the scan hands out lead back
 * to its contract?
 *
 * The scan turns a contract into a coin's name, and every read turns the name back into a contract. The two directions
 * live in different files, so on 2026-12-22 our own scan handed out 17 names that led nowhere. This is the one check that
 * holds one direction against the other: the test runs it over recorded lists, the daily listing check over live ones.
 * It reads an exchange only through the readers the scan itself uses.
 */
import { venueNativeName } from './asset-class-detection.js';
import { readHlMarketListing, resolveHlMarket } from './adapters/hyperliquid.js';
import { fetchVenueUniverse, getLastAdmission, lastVenueList, refreshVenueList } from './exchange-universe.js';
import { gateList } from './universe-admission.js';
import type { ExchangeId } from '../types.js';

export interface HandedOut { contract: string; name: string }
export interface ScanNames {
  handedOut: HandedOut[];
  /** Does the exchange trade this contract now, by its own status? */
  trades: (contract: string) => boolean;
}

/** What the scan hands out on an exchange, and which of its contracts trade. Throws when one of the lists can't be read. */
export async function scanNames(exchange: ExchangeId): Promise<ScanNames> {
  await fetchVenueUniverse(exchange);
  const handedOut = (getLastAdmission(exchange, 'sot')?.decisions ?? [])
    .flatMap((d) => (d.decision.admit && d.coin ? [{ contract: d.symbol, name: d.coin }] : []));
  if (exchange === 'HL') {
    const listing = readHlMarketListing();
    const trading = new Set([...(listing?.markets.values() ?? [])].filter((m) => !m.delisted).map((m) => m.market));
    return { handedOut, trades: (market) => trading.has(market) };
  }
  await refreshVenueList(exchange);
  const list = gateList(exchange);
  const listed = new Map(lastVenueList(exchange)?.pages.flatMap((page) => [...page]) ?? []);
  return {
    handedOut,
    trades: (contract) => {
      const fields = listed.get(contract);
      return fields !== undefined && list?.isTradeable(fields, Date.now()) === true;
    },
  };
}

export type WayBack = (exchange: ExchangeId, name: string) => Promise<string | null> | string | null;
/** The exchange's own converter: the contract a call for this name reads. */
export const wayBack: WayBack = async (exchange, name) =>
  exchange === 'HL' ? (await resolveHlMarket(name))?.market ?? null : venueNativeName(exchange, name);

/** A contract that trades and that no name reaches. */
export interface UnreachedContract extends HandedOut {
  exchange: ExchangeId;
  /** The trading contract its name leads to instead, or null when the name leads to none. */
  answers: string | null;
}

/**
 * The trading contracts whose own name does not lead back to them, A–Z, and how many trade at all. Two that trade under
 * one name need no rule of their own: a name leads to one contract, so the other one is on this list.
 */
export async function unreachedContracts(
  exchange: ExchangeId, back: WayBack = wayBack,
): Promise<{ trading: number; unreached: UnreachedContract[] }> {
  const { handedOut, trades } = await scanNames(exchange);
  const trading = handedOut.filter((h) => trades(h.contract));
  const unreached: UnreachedContract[] = [];
  for (const h of trading) {
    const to = await back(exchange, h.name);
    if (to !== h.contract) unreached.push({ ...h, exchange, answers: to !== null && trades(to) ? to : null });
  }
  return { trading: trading.length, unreached: unreached.sort((a, b) => (a.contract < b.contract ? -1 : 1)) };
}

/**
 * Contracts known to be out of reach, with who puts that right and the last day that excuses it. After that day the
 * daily check reports the contract. No test reads the clock, so the date can't turn another change's land red; an entry
 * that is no longer needed does fail `scan-name-reach.test.ts`.
 *
 * Binance's `CATUSDT` is Caterpillar, a stock since 2026-07, while CAT there means the memecoin's `1000CATUSDT`, listed in
 * 2024. The stock needs a name of its own in `adapters/binance.ts`; its entry goes with that change.
 */
export const NOT_YET: Partial<Record<ExchangeId, { contracts: readonly string[]; owner: string; since: string; until: string }>> = {
  BINANCE: { contracts: ['CATUSDT'], owner: 'ARC-LISTING-TRUTH T1', since: '2026-12-23', until: '2027-02-01' },
};

/** Is this contract's entry in `NOT_YET` still good on that day (UTC)? */
export function isExcused({ exchange, contract }: Pick<UnreachedContract, 'exchange' | 'contract'>, now: number): boolean {
  const entry = NOT_YET[exchange];
  return entry !== undefined && entry.contracts.includes(contract) && new Date(now).toISOString().slice(0, 10) <= entry.until;
}
