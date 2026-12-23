/**
 * coin-name-store.ts — the two tables of the coin names (OPS-COIN-NAMES-W2).
 *
 * `coin_names` has one row per exchange and symbol. A contract that leaves its exchange keeps its row, because calls we
 * stored under its key still need its name. `coin_name_runs` has one row per finished run, written last: names without
 * a record are an unfinished first store.
 *
 * ONE ASSET IS WRITTEN AT ONCE. A process can die between two blocks, and half an asset under its new name is worse than
 * the whole of it an hour late. So a block takes every row that shares an asset with one of its rows, before or after.
 */
import type { AssetClassAnswer } from './asset-class-detection.js';
import type { NameRow } from './coin-names.js';
import { dbExec, dbQuery } from './performance-db.js';

const TS = process.env.DATABASE_URL ? 'TIMESTAMPTZ' : 'TIMESTAMP';

/** A contract's name with what the next run needs to know about the contract. */
export interface StoredName extends NameRow {
  base: string;
  display: readonly string[];
  assetClass: AssetClassAnswer;
  /** The hour it was given its present name; null without one. */
  namedHour: number | null;
  /** The hour it was gone from its exchange's list; null while it is on it. */
  leftHour: number | null;
}

export interface RunRecord {
  /** When its prices were read, in ms since 1970. */
  ranAt: number;
  hour: number;
  contracts: number;
  assets: number;
  nameless: number;
  /** Contracts under another name than an hour ago, on their exchange's list since, and gone from it since. */
  changed: number;
  added: number;
  gone: number;
  /** Open questions without closes. */
  unread: number;
  closesRead: number;
  /** The exchanges without a list, whose contracts came from the table. */
  fromTable: readonly string[];
  log: readonly (readonly string[])[];
  /** The longest the rule held the server up in one go. */
  ruleMs: number;
}

const DDL = `
  CREATE TABLE IF NOT EXISTS coin_names (
    exchange TEXT NOT NULL,
    symbol TEXT NOT NULL,
    base TEXT NOT NULL,
    key TEXT NOT NULL,
    call TEXT NOT NULL,
    display TEXT NOT NULL,
    asset_class TEXT,
    name TEXT,
    asset TEXT NOT NULL,
    asset_name TEXT,
    unit DOUBLE PRECISION NOT NULL,
    kind TEXT NOT NULL,
    linked INTEGER NOT NULL,
    misses INTEGER NOT NULL,
    listed TEXT NOT NULL,
    former TEXT NOT NULL,
    named_hour INTEGER,
    left_hour INTEGER,
    PRIMARY KEY (exchange, symbol)
  );
  CREATE TABLE IF NOT EXISTS coin_name_runs (
    hour INTEGER PRIMARY KEY,
    ran_at ${TS} NOT NULL,
    contracts INTEGER NOT NULL,
    assets INTEGER NOT NULL,
    nameless INTEGER NOT NULL,
    changed INTEGER NOT NULL,
    added INTEGER NOT NULL,
    gone INTEGER NOT NULL,
    unread INTEGER NOT NULL,
    closes_read INTEGER NOT NULL,
    from_table TEXT NOT NULL,
    log TEXT NOT NULL,
    rule_ms INTEGER NOT NULL
  );
`;

/** Before every run, not once per process: a database that was away at the first one gets its tables at the next. */
export function createCoinNameTables(): void {
  dbExec(DDL);
}

type Value = string | number | null;

/** The columns of `coin_names` in the order of its INSERT. */
const valuesOf = (row: StoredName): Value[] => [
  row.exchange, row.symbol, row.base, row.key, row.call, JSON.stringify(row.display), row.assetClass, row.name, row.asset,
  row.assetName, row.unit, row.kind, row.linked ? 1 : 0, row.misses, JSON.stringify(row.listed), JSON.stringify(row.former),
  row.namedHour, row.leftHour,
];

interface NameColumns {
  exchange: string; symbol: string; base: string; key: string; call: string; display: string; asset_class: string | null;
  name: string | null; asset: string; asset_name: string | null; unit: number; kind: string; linked: number; misses: number;
  listed: string; former: string; named_hour: number | null; left_hour: number | null;
}

const list = (json: string): string[] => JSON.parse(json) as string[];

/** Every contract we have named, the ones that left their exchange included. */
export async function loadNames(): Promise<StoredName[]> {
  const rows = await dbQuery<NameColumns>('SELECT * FROM coin_names ORDER BY exchange, symbol');
  return rows.map((row) => ({
    exchange: row.exchange, symbol: row.symbol, base: row.base, key: row.key, call: row.call, display: list(row.display),
    assetClass: row.asset_class as AssetClassAnswer, name: row.name, asset: row.asset, assetName: row.asset_name,
    unit: row.unit, kind: row.kind, linked: row.linked === 1, misses: row.misses, listed: list(row.listed),
    former: list(row.former), namedHour: row.named_hour, leftHour: row.left_hour,
  }));
}

const idOf = (row: StoredName): string => `${row.exchange}|${row.symbol}`;

/** What must be written, in groups that belong into one block each. */
function changedAssets(before: readonly StoredName[], after: readonly StoredName[]): StoredName[][] {
  const stored = new Map(before.map((row) => [idOf(row), row]));
  // Every row ties the asset it was in to the one it is in now.
  const tiedTo = new Map<string, string>();
  const rootOf = (asset: string): string => {
    let root = asset;
    for (let next = tiedTo.get(root); next !== undefined; next = tiedTo.get(root)) root = next;
    return root;
  };
  for (const row of after) {
    const [was, is] = [rootOf(stored.get(idOf(row))?.asset ?? row.asset), rootOf(row.asset)];
    if (was !== is) tiedTo.set(was, is);
  }
  const groups = new Map<string, StoredName[]>();
  for (const row of after) {
    const was = stored.get(idOf(row));
    if (was && JSON.stringify(valuesOf(was)) === JSON.stringify(valuesOf(row))) continue;
    const root = rootOf(row.asset);
    groups.set(root, [...(groups.get(root) ?? []), row]);
  }
  return [...groups.values()];
}

/** A block is full from here on. With 18 columns a row it stays far below what one statement takes (SQLite: 32,766). */
const BLOCK_ROWS = 500;

/** Writes the rows of `after` that differ from `before`, which is the table as it stands. Returns how many. */
export async function storeNames(before: readonly StoredName[], after: readonly StoredName[]): Promise<number> {
  const blocks: StoredName[][] = [];
  for (const group of changedAssets(before, after)) {
    const last = blocks.at(-1);
    if (last && last.length < BLOCK_ROWS) last.push(...group);
    else blocks.push([...group]);
  }
  let written = 0;
  for (const block of blocks) {
    const values = block.map(valuesOf);
    const rows = await dbQuery(
      `INSERT INTO coin_names (exchange, symbol, base, key, call, display, asset_class, name, asset, asset_name, unit, kind,
         linked, misses, listed, former, named_hour, left_hour)
       VALUES ${values.map((row) => `(${row.map(() => '?').join(', ')})`).join(', ')}
       ON CONFLICT (exchange, symbol) DO UPDATE SET
         base = excluded.base, key = excluded.key, call = excluded.call, display = excluded.display,
         asset_class = excluded.asset_class, name = excluded.name, asset = excluded.asset, asset_name = excluded.asset_name,
         unit = excluded.unit, kind = excluded.kind, linked = excluded.linked, misses = excluded.misses,
         listed = excluded.listed, former = excluded.former, named_hour = excluded.named_hour, left_hour = excluded.left_hour
       RETURNING symbol`,
      values.flat(),
    );
    if (rows.length !== block.length) throw new Error(`coin_names took ${rows.length} of ${block.length} rows`);
    written += rows.length;
  }
  return written;
}

/** When the last finished run read its prices, in ms since 1970, or null before the first. */
export async function lastRunAt(): Promise<number | null> {
  const [last] = await dbQuery<{ ran_at: string | Date }>('SELECT ran_at FROM coin_name_runs ORDER BY hour DESC LIMIT 1');
  return last ? new Date(last.ran_at).getTime() : null;
}

/** The run is finished: its names count from here on. */
export async function recordRun(run: RunRecord): Promise<void> {
  const rows = await dbQuery(
    `INSERT INTO coin_name_runs (hour, ran_at, contracts, assets, nameless, changed, added, gone, unread, closes_read,
       from_table, log, rule_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     RETURNING hour`,
    [run.hour, new Date(run.ranAt).toISOString(), run.contracts, run.assets, run.nameless, run.changed, run.added, run.gone,
      run.unread, run.closesRead, JSON.stringify(run.fromTable), JSON.stringify(run.log), run.ruleMs],
  );
  if (rows.length !== 1) throw new Error('coin_name_runs took no row');
}
