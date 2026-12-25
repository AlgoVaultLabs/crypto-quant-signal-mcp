/**
 * coin-name-lock.test.ts — no answer carries a raw code (OPS-COIN-NAMES-W3).
 *
 * The compiler holds it: an answer's `coin` is a `CoinName`, which only the names or `asCoinName` make. What the compiler
 * can't hold is pinned here: who casts, who calls `asCoinName`, and how many names of the recorded day reach their contract.
 */
import { readdirSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { venueNativeName } from '../../src/lib/asset-class-detection.js';
import { _useCoinNamesForTest, coinNames } from '../../src/lib/coin-name-edge.js';
import type { StoredName } from '../../src/lib/coin-name-store.js';
import { nameContracts, type ContractFacts } from '../../src/lib/coin-names.js';
import type { ExchangeId } from '../../src/types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCES = readdirSync(path.join(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((file) => file.endsWith('.ts')).map((file) => `src/${file}`).sort();

/** Every answer a caller reads a coin in, and where its type lives. */
const ANSWERS: Record<string, string> = {
  GridCell: './types.js',
  TradeCallResult: './types.js',
  FundingArbOpportunity: './types.js',
  MarketRegimeResult: './types.js',
  GetSrZonesResponse: './tools/get-sr-zones.js',
  GetSrZonesRefusal: './tools/get-sr-zones.js',
  PreTradeCheckResponse: './tools/pre-trade-check.js',
  EnrichedScanCall: './lib/scan-digest.js',
  ScanCallItem: './lib/trade-call-scanner.js',
  RegimeScanRow: './lib/market-regime-scanner.js',
  WebhookPayloadData: './lib/webhook-delivery.js',
};

/** What tsc says about a file of `lines` in src/: the error codes, by line. */
function diagnose(lines: string[]): Record<number, number[]> {
  const code = lines.join('\n');
  const probe = path.join(ROOT, 'src', '__coin_name_lock_probe__.ts');
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.Node16, moduleResolution: ts.ModuleResolutionKind.Node16,
    strict: true, noEmit: true, skipLibCheck: true, types: ['node'], resolveJsonModule: true, esModuleInterop: true,
  };
  const host = ts.createCompilerHost(options);
  const disk = { getSourceFile: host.getSourceFile, fileExists: host.fileExists, readFile: host.readFile };
  host.getSourceFile = (file, language, ...rest) =>
    file === probe ? ts.createSourceFile(file, code, language) : disk.getSourceFile.call(host, file, language, ...rest);
  host.fileExists = (file) => file === probe || disk.fileExists.call(host, file);
  host.readFile = (file) => (file === probe ? code : disk.readFile.call(host, file));
  const program = ts.createProgram([probe], options, host);
  const source = program.getSourceFile(probe)!;
  const found: Record<number, number[]> = {};
  for (const { start, code: error } of program.getSemanticDiagnostics(source)) {
    (found[source.getLineAndCharacterOfPosition(start!).line] ??= []).push(error);
  }
  return found;
}

describe('the eleven answers (AC 4.1)', () => {
  it('take a CoinName and refuse a plain string', () => {
    const types = Object.keys(ANSWERS);
    const imports = types.map((type) => `import type { ${type} } from '${ANSWERS[type]}';`);
    const given = [
      "import type { CoinName } from './lib/coin-names.js';",
      'declare const raw: string; declare const name: CoinName;',
      'type CoinOf<T> = T extends { coin: infer Coin } ? Coin : never;',
    ];
    const plain = types.map((type) => `export const plain${type}: CoinOf<${type}> = raw;`);
    const named = types.map((type) => `export const named${type}: CoinOf<${type}> = name;`);
    const from = imports.length + given.length;
    expect(diagnose([...imports, ...given, ...plain, ...named])).toEqual(
      Object.fromEntries(types.map((_type, i) => [from + i, [2322]])),
    );
  }, 60_000);

  it('get their name from the names: nobody else casts, and few make one from text', () => {
    const casts: string[] = [];
    const makers: string[] = [];
    for (const file of SOURCES) {
      const source = ts.createSourceFile(file, readFileSync(path.join(ROOT, file), 'utf8'), ts.ScriptTarget.ES2022, true);
      const visit = (node: ts.Node): void => {
        if ((ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) && /\bCoinName\b/.test(node.type.getText(source))) casts.push(file);
        if (ts.isCallExpression(node) && node.expression.getText(source).endsWith('asCoinName')) makers.push(file);
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(SOURCES.length).toBeGreaterThan(300);
    expect([...new Set(casts)]).toEqual(['src/lib/coin-names.ts']);
    expect([...new Set(makers)]).toEqual([
      'src/lib/coin-name-edge.ts',
      'src/lib/market-regime-scanner.ts', 'src/lib/scan-digest.ts', 'src/lib/trade-call-scanner.ts', // a row built by a test without a name
      'src/lib/webhook-delivery.ts', // an event queued without names
      'src/scripts/agent-forum-post.ts', // a name read back from our own answer
      'src/tools/get-sr-zones.ts', // an exchange the tool doesn't serve: the caller's own text
    ]);
  });
});

describe('the recorded day, counted as before the wave (AC 4.2)', () => {
  afterEach(() => {
    _useCoinNamesForTest(null);
    vi.unstubAllEnvs();
  });

  it("every usual name reaches its contract, but rule 6's", async () => {
    const fixture = <T>(name: string): T =>
      JSON.parse(gunzipSync(readFileSync(path.join(ROOT, 'tests/fixtures/coin-names', `${name}.json.gz`))).toString('utf8')) as T;
    const packed = fixture<{ hour: number; closes: Record<string, [number, number, (number | null)[]]> }>('closes');
    const closes = Object.fromEntries(Object.entries(packed.closes).map(([id, [start, first, steps]]) => {
      let level = 100_000;
      const from = packed.hour - 72 + start;
      const later = steps.flatMap((step, i) => (step === null ? [] : [[from + i + 1, ((level += step) * first) / 100_000]]));
      return [id, Object.fromEntries([[from, first], ...later]) as Record<string, number>];
    }));
    const day = nameContracts({ hour: packed.hour, contracts: fixture<ContractFacts[]>('contracts'), closes }).rows
      .map((r): StoredName => ({ ...r, base: r.key, display: [], assetClass: null, namedHour: packed.hour, leftHour: null }));
    const symbols = new Set(day.map((r) => `${r.exchange}|${r.symbol}`));
    const hlKeys = new Map(day.filter((r) => r.exchange === 'HL').map((r) => [r.key, r.symbol]));

    /** The contract an exchange's adapter asks for when a caller types each contract's usual name. */
    const count = async (state: 'on' | 'off') => {
      vi.stubEnv('COIN_NAMES', state);
      _useCoinNamesForTest(state === 'on' ? day : null);
      const names = await coinNames();
      const [none, another]: [string[], string[]] = [[], []];
      for (const { exchange, symbol, name } of day) {
        if (name === null) continue;
        const { key } = names.find(exchange as ExchangeId, name);
        const asked = exchange === 'HL' ? hlKeys.get(key) : venueNativeName(exchange as ExchangeId, key);
        if (asked === symbol) continue;
        (asked && symbols.has(`${exchange}|${asked}`) ? another : none).push(`${exchange} ${symbol}`);
      }
      return { none, another };
    };

    const before = await count('off');
    const after = await count('on');
    console.log(`[AC 4.2] off: ${before.none.length} reach nothing, ${before.another.length} another contract; on: ${after.none.length} and ${after.another.length}`);
    expect(before.none.length).toBeGreaterThan(900);
    expect(before.another.length).toBeGreaterThan(0);
    expect(after).toEqual({ none: ['BINANCE CATUSDT'], another: [] });
  });
});
