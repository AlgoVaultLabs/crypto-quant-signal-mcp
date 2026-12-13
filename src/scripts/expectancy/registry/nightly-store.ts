// expectancy/registry/nightly-store.ts — AOE-CONDITION-NIGHTLY-W1 (T12): what the incremental scorer stores, and how.
//
// Two kinds of row, both final when written and never rewritten (migration 062, insert-only like 060):
//   facts    per (venue, tf, traded side, hold, call): the power gate's inputs — each bracket of that hold, in
//            BRACKET_MENU order, as its drop (bench-sim.ts DROPS) or its stopPct. No outcome. Written once the call's
//            UTC day plus the hold has ended inside the archive (registry-live.ts pass 1's maturity), so the power gate
//            never reloads an archive. An `unpublished` call is never a fact: a late file can still publish it.
//   records  per (venue, tf, traded side, bracket, coin, UTC day, part): the trades of the powered windows — the calls'
//            own records (keyed by signal id) and the random arm's draws 0..n−1 of that stratum's stream (bench-random.ts:
//            prefix stable, so a later part only extends it). Shared by every condition with that traded side and
//            bracket: a challenger reads the incumbent's records, never a copy. Written only once every call of the
//            stratum has matured, and only for a window the power gate let through.
// A record holds what the trade row needs and nothing derivable: the entry minute comes from the call (or the draw's
// minute of day), the exit is minutes after the entry, a null mark is NaN. Little-endian, fixed width.
import { BRACKET_MENU, type Bracket } from '../brackets.js';
import { DROPS, type Drop } from '../bench/bench-sim.js';
import type { TradeSide } from '../expectancy.js';
import type { Db } from './registry-db.js';

const FACT_W = 9, ID_W = 8;
/** A packed call record's bytes, and a draw's (its minute of day first): the one reader (nightly-tasks.ts) reads them as stored. */
export const CALL_W = 29, DRAW_W = 31;

/** The brackets of one hold, in BRACKET_MENU order — a facts row's layout. */
export const bracketsOfHold = (holdH: number): Bracket[] => BRACKET_MENU.filter((b) => b.holdH === holdH);

export interface Rec { kind: number; stopPct: number; markPct: number; fundingPct: number; exitOffMin: number }
export interface DrawRec extends Rec { minuteOfDay: number }
export interface FactsKey { venue: string; tf: string; side: TradeSide; holdMin: number }
export interface GroupKey { venue: string; tf: string; side: TradeSide; bracket: string }
export interface Part { coin: string; dayMs: number; part: number; runId: string; callIds: number[]; calls: Rec[]; drawsFrom: number; draws: DrawRec[] }
export interface Stock { coin: string; dayMs: number; part: number; callIds: number[]; drawsTo: number }
/** A stored part as its packed bytes (the codec below): what the score's worker processes are handed and decode. */
export interface RawPart { coin: string; dayMs: number; part: number; runId: string; callIds: Uint8Array; calls: Uint8Array; drawsFrom: number; draws: Uint8Array }

/** The one store interface: Postgres (pgStore, migration 062) in production, memory in the fixtures and a dry run. */
export interface NightlyStore {
  /** The stored facts of a key: signal id → the raw facts row (factOf reads one bracket of it). */
  facts(k: FactsKey): Promise<Map<number, Uint8Array>>;
  putFacts(k: FactsKey, runId: string, rows: ReadonlyArray<{ callId: number; facts: Uint8Array }>): Promise<number>;
  /** What a group holds, without its records: per stored part, its calls and how far its stratum's draws reach. */
  stock(g: GroupKey): Promise<Stock[]>;
  parts(g: GroupKey): Promise<Part[]>;
  /** `parts`, still packed (coin, day, part order): the main process never decodes a group's records. */
  rawParts(g: GroupKey): Promise<RawPart[]>;
  putParts(g: GroupKey, parts: readonly Part[]): Promise<number>;
}

// ── the codec ───────────────────────────────────────────────────────────────────────────────────────────────────────
export function encodeFacts(fs: ReadonlyArray<{ drop: Drop | null; stopPct: number }>): Uint8Array {
  const b = new Uint8Array(fs.length * FACT_W), v = new DataView(b.buffer);
  fs.forEach((f, i) => {
    const code = f.drop === null ? 0 : DROPS.indexOf(f.drop) + 1;
    if (code < 0 || (f.drop !== null && code === 0)) throw new Error(`facts: unknown drop ${String(f.drop)}`);
    v.setUint8(i * FACT_W, code); v.setFloat64(i * FACT_W + 1, f.drop === null ? f.stopPct : NaN, true);
  });
  return b;
}
/** Bracket i of a facts row: its drop, or null and its stopPct. */
export function factOf(b: Uint8Array, i: number): { drop: Drop | null; stopPct: number } {
  if ((i + 1) * FACT_W > b.length) throw new Error(`facts: bracket ${i} past a ${b.length}-byte row`);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), code = v.getUint8(i * FACT_W);
  if (code > DROPS.length) throw new Error(`facts: drop code ${code}`);
  return { drop: code === 0 ? null : DROPS[code - 1], stopPct: v.getFloat64(i * FACT_W + 1, true) };
}

function putRec(v: DataView, o: number, r: Rec): void {
  if (!Number.isInteger(r.exitOffMin) || r.exitOffMin < 0 || r.exitOffMin > 0xffffffff) throw new Error(`record: exit ${r.exitOffMin} min after entry is no whole minute`);
  v.setUint8(o, r.kind); v.setFloat64(o + 1, r.stopPct, true); v.setFloat64(o + 9, r.markPct, true); v.setFloat64(o + 17, r.fundingPct, true); v.setUint32(o + 25, r.exitOffMin, true);
}
const getRec = (v: DataView, o: number): Rec => ({ kind: v.getUint8(o), stopPct: v.getFloat64(o + 1, true), markPct: v.getFloat64(o + 9, true), fundingPct: v.getFloat64(o + 17, true), exitOffMin: v.getUint32(o + 25, true) });

export function encodeIds(ids: readonly number[]): Uint8Array {
  const b = new Uint8Array(ids.length * ID_W), v = new DataView(b.buffer);
  ids.forEach((x, i) => { if (!Number.isSafeInteger(x)) throw new Error(`record: signal id ${x}`); v.setFloat64(i * ID_W, x, true); });
  return b;
}
export function decodeIds(b: Uint8Array): number[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out: number[] = [];
  for (let o = 0; o + ID_W <= b.length; o += ID_W) out.push(v.getFloat64(o, true));
  return out;
}
export function encodeCalls(rs: readonly Rec[]): Uint8Array {
  const b = new Uint8Array(rs.length * CALL_W), v = new DataView(b.buffer);
  rs.forEach((r, i) => putRec(v, i * CALL_W, r));
  return b;
}
export function decodeCalls(b: Uint8Array): Rec[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out: Rec[] = [];
  for (let o = 0; o + CALL_W <= b.length; o += CALL_W) out.push(getRec(v, o));
  return out;
}
export function encodeDraws(rs: readonly DrawRec[]): Uint8Array {
  const b = new Uint8Array(rs.length * DRAW_W), v = new DataView(b.buffer);
  rs.forEach((r, i) => { if (!Number.isInteger(r.minuteOfDay) || r.minuteOfDay < 0 || r.minuteOfDay >= 1440) throw new Error(`record: minute of day ${r.minuteOfDay}`); v.setUint16(i * DRAW_W, r.minuteOfDay, true); putRec(v, i * DRAW_W + 2, r); });
  return b;
}
export function decodeDraws(b: Uint8Array): DrawRec[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out: DrawRec[] = [];
  for (let o = 0; o + DRAW_W <= b.length; o += DRAW_W) out.push({ minuteOfDay: v.getUint16(o, true), ...getRec(v, o + 2) });
  return out;
}

const decodePart = (r: RawPart): Part => ({
  coin: r.coin, dayMs: r.dayMs, part: r.part, runId: r.runId, callIds: decodeIds(r.callIds), calls: decodeCalls(r.calls), drawsFrom: r.drawsFrom, draws: decodeDraws(r.draws),
});
const encodePart = (p: Part): RawPart => ({
  coin: p.coin, dayMs: p.dayMs, part: p.part, runId: p.runId, callIds: encodeIds(p.callIds), calls: encodeCalls(p.calls), drawsFrom: p.drawsFrom, draws: encodeDraws(p.draws),
});

// ── memory (the fixtures, and a dry run's writes) ──────────────────────────────────────────────────────────────────
const fk = (k: FactsKey): string => `${k.venue}|${k.tf}|${k.side}|${k.holdMin}`;
const gk = (g: GroupKey): string => `${g.venue}|${g.tf}|${g.side}|${g.bracket}`;
const pk = (p: Pick<Part, 'coin' | 'dayMs' | 'part'>): string => `${p.coin}|${p.dayMs}|${p.part}`;

export interface MemoryStore extends NightlyStore { readonly factRows: Map<string, Map<number, Uint8Array>>; readonly partRows: Map<string, Map<string, Part>> }
/** An insert-only store in memory: a second write of a key throws, as 062's primary keys refuse it. */
export function memoryStore(): MemoryStore {
  const factRows = new Map<string, Map<number, Uint8Array>>(), partRows = new Map<string, Map<string, Part>>();
  const copy = (p: Part): Part => ({ ...p, callIds: [...p.callIds], calls: p.calls.map((r) => ({ ...r })), draws: p.draws.map((r) => ({ ...r })) });
  const parts = async (g: GroupKey): Promise<Part[]> =>
    [...(partRows.get(gk(g))?.values() ?? [])].sort((a, b) => (a.coin < b.coin ? -1 : a.coin > b.coin ? 1 : a.dayMs - b.dayMs || a.part - b.part)).map(copy);
  return {
    factRows, partRows,
    async facts(k) { return new Map([...(factRows.get(fk(k)) ?? new Map<number, Uint8Array>())].map(([id, b]) => [id, b.slice()] as const)); },
    async putFacts(k, _runId, rows) {
      const m = factRows.get(fk(k)) ?? new Map<number, Uint8Array>();
      for (const r of rows) { if (m.has(r.callId)) throw new Error(`facts ${fk(k)} ${r.callId}: stored already (insert only)`); m.set(r.callId, r.facts.slice()); }
      factRows.set(fk(k), m);
      return rows.length;
    },
    async stock(g) { return [...(partRows.get(gk(g))?.values() ?? [])].map((p) => ({ coin: p.coin, dayMs: p.dayMs, part: p.part, callIds: [...p.callIds], drawsTo: p.drawsFrom + p.draws.length })); },
    parts,
    async rawParts(g) { return (await parts(g)).map(encodePart); },
    async putParts(g, parts) {
      const m = partRows.get(gk(g)) ?? new Map<string, Part>();
      for (const p of parts) { if (m.has(pk(p))) throw new Error(`records ${gk(g)} ${pk(p)}: stored already (insert only)`); m.set(pk(p), copy(p)); }
      partRows.set(gk(g), m);
      return parts.length;
    },
  };
}

/** A dry run's store: reads see the base and this run's writes; writes stay in memory. */
export function overlayStore(base: NightlyStore): NightlyStore {
  const mem = memoryStore();
  return {
    async facts(k) { const a = await base.facts(k); for (const [id, b] of await mem.facts(k)) a.set(id, b); return a; },
    putFacts: (k, runId, rows) => mem.putFacts(k, runId, rows),
    async stock(g) { return [...(await base.stock(g)), ...(await mem.stock(g))]; },
    async parts(g) { return [...(await base.parts(g)), ...(await mem.parts(g))]; },
    async rawParts(g) { return [...(await base.rawParts(g)), ...(await mem.rawParts(g))]; },
    putParts: (g, parts) => mem.putParts(g, parts),
  };
}

// ── Postgres (migration 062) ───────────────────────────────────────────────────────────────────────────────────────
const BATCH = 500;
const bytesOf = (x: unknown): Uint8Array => {
  if (x instanceof Uint8Array) return x;
  throw new Error(`a bytea column came back as ${typeof x}`);
};
async function insertRows(db: Db, table: string, cols: readonly string[], rows: ReadonlyArray<readonly unknown[]>): Promise<number> {
  let n = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const values = batch.map((r, k) => `(${r.map((_, j) => `$${k * cols.length + j + 1}`).join(', ')})`).join(', ');
    // A plain INSERT: a key stored already is an error, never a silent skip (a record is written once).
    const got = await db.query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES ${values} RETURNING 1 AS ok`, batch.flat());
    n += got.length;
  }
  return n;
}
const FACT_COLS = ['venue', 'timeframe', 'traded_side', 'hold_min', 'call_id', 'run_id', 'facts'] as const;
const PART_COLS = ['venue', 'timeframe', 'traded_side', 'bracket', 'coin', 'day_ms', 'part', 'run_id', 'call_ids', 'calls', 'draws_from', 'draws_to', 'draws'] as const;
const GROUP_WHERE = 'venue = $1 AND timeframe = $2 AND traded_side = $3 AND bracket = $4';

/** The 062 tables through the app's query handle; `toBytes` adapts a driver's bytea parameter type. */
export function pgStore(db: Db, toBytes: (b: Uint8Array) => unknown = (b) => Buffer.from(b.buffer, b.byteOffset, b.byteLength)): NightlyStore {
  const rawParts = async (g: GroupKey): Promise<RawPart[]> => {
    const rows = await db.query<Record<string, unknown>>(
      `SELECT coin, day_ms, part, run_id, call_ids, calls, draws_from, draws FROM aoe_condition_records WHERE ${GROUP_WHERE} ORDER BY coin, day_ms, part`, [g.venue, g.tf, g.side, g.bracket]);
    return rows.map((r) => ({
      coin: String(r.coin), dayMs: Number(r.day_ms), part: Number(r.part), runId: String(r.run_id), callIds: bytesOf(r.call_ids),
      calls: bytesOf(r.calls), drawsFrom: Number(r.draws_from), draws: bytesOf(r.draws),
    }));
  };
  return {
    async facts(k) {
      const rows = await db.query<{ call_id: unknown; facts: unknown }>(
        'SELECT call_id, facts FROM aoe_condition_facts WHERE venue = $1 AND timeframe = $2 AND traded_side = $3 AND hold_min = $4', [k.venue, k.tf, k.side, k.holdMin]);
      return new Map(rows.map((r) => [Number(r.call_id), bytesOf(r.facts)] as const));
    },
    putFacts: (k, runId, rows) => insertRows(db, 'aoe_condition_facts', FACT_COLS, rows.map((r) => [k.venue, k.tf, k.side, k.holdMin, r.callId, runId, toBytes(r.facts)])),
    async stock(g) {
      const rows = await db.query<Record<string, unknown>>(`SELECT coin, day_ms, part, call_ids, draws_to FROM aoe_condition_records WHERE ${GROUP_WHERE}`, [g.venue, g.tf, g.side, g.bracket]);
      return rows.map((r) => ({ coin: String(r.coin), dayMs: Number(r.day_ms), part: Number(r.part), callIds: decodeIds(bytesOf(r.call_ids)), drawsTo: Number(r.draws_to) }));
    },
    async parts(g) { return (await rawParts(g)).map(decodePart); },
    rawParts,
    putParts: (g, parts) => insertRows(db, 'aoe_condition_records', PART_COLS, parts.map((p) => {
      if (p.callIds.length !== p.calls.length) throw new Error(`records ${gk(g)} ${pk(p)}: ${p.callIds.length} ids for ${p.calls.length} records`);
      return [g.venue, g.tf, g.side, g.bracket, p.coin, p.dayMs, p.part, p.runId, toBytes(encodeIds(p.callIds)), toBytes(encodeCalls(p.calls)), p.drawsFrom, p.drawsFrom + p.draws.length, toBytes(encodeDraws(p.draws))];
    })),
  };
}
