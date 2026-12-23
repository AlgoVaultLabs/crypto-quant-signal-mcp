/**
 * x402-channel-record: is every payment that reached us in the ledger, once and right?
 * (OPS-A2MCP-SETTLEMENT-RECORDING-W1 CH2)
 *
 * Reads what each payment channel itself says we were paid, reads `processed_x402_payments`, and names every
 * difference. It writes nothing without `--execute`, and it owns no schedule.
 *
 *   docker exec <app container> node /app/dist/scripts/x402-channel-record.js [flags]
 *
 *   --since <ISO>     judge from this time on: a date, or a time with its zone. Default: everything
 *   --json            one line of JSON in place of the text. It holds full wallets: keep it out of the repo
 *   --channels-only   read the channels, add them up, and leave the database closed
 *   --execute         write what the channels know into the ledger, then compare again
 *   --tools <file>    which tool a missing payment bought: JSON, {"<ref>": "<tool>"}. Unnamed ones say so
 *   --self-test       prove on planted ledgers that the comparison can fail. No network, no database
 *
 * Gate on the last line, `X402_CHANNEL_RECORD_VERDICT=`:
 *   PASS           exit 0   every channel was read in full, and the ledger says the same
 *   FAIL           exit 1   every channel was read in full, and the ledger differs
 *   INDETERMINATE  exit 3   something could not be read, so no difference is named and nothing more is written
 * With `--channels-only` a PASS says only that every channel was read in full and adds up.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { runScript } from '../lib/script-lifecycle.js';
import { isDiscoverableTool } from '../lib/x402-bazaar.js';
import {
  LIMITS, SETTLING_MS, compareLedger, correctLedger, inPeriod, liveChannels, readChannels, readLedger, saysPaid, selfTest, unreadRails,
  type Comparison, type Correction, type Finding, type Limits,
} from '../lib/x402-channel-record.js';
import { LEDGER_RAILS } from '../lib/x402-idempotency-store.js';
import { isOperatorWallet, truncateWallet } from '../lib/x402-operator-wallets.js';

const EXIT = { PASS: 0, FAIL: 1, INDETERMINATE: 3 } as const;
type Verdict = keyof typeof EXIT;

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Resolves to the exit code, and never rejects: a throw would exit 1, which says FAIL. */
export async function main(argv: string[] = process.argv.slice(2), limits: Limits = LIMITS): Promise<number> {
  let verdict: Verdict = 'INDETERMINATE';
  try {
    const flags = readFlags(argv);
    if (flags.selfTest) {
      const wrong = selfTest(compareLedger);
      for (const line of wrong) console.log(`  ${line}`);
      console.log(`X402_CHANNEL_RECORD_SELFTEST_VERDICT=${wrong.length === 0 ? 'PASS' : 'FAIL'}`);
      return wrong.length === 0 ? EXIT.PASS : EXIT.FAIL;
    }
    const report = await readAndCompare(flags, limits);
    if (flags.json) console.log(JSON.stringify(report)); else print(report);
    verdict = report.verdict;
  } catch (err) {
    console.log(`[x402-channel-record] ${words(err)}`);
  }
  console.log(`X402_CHANNEL_RECORD_VERDICT=${verdict}`);
  return EXIT[verdict];
}

type Flags = ReturnType<typeof readFlags>;

function readFlags(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      since: { type: 'string' }, tools: { type: 'string' }, json: { type: 'boolean', default: false },
      'channels-only': { type: 'boolean', default: false }, execute: { type: 'boolean', default: false }, 'self-test': { type: 'boolean', default: false },
    },
  });
  if (values.execute && values['channels-only']) throw new Error('--execute writes the ledger, and --channels-only leaves it closed');
  const until = Date.now() - SETTLING_MS;
  const since = values.since === undefined ? undefined : timeOf(values.since);
  if (since !== undefined && !(since < until)) throw new Error(`--since ${values.since} leaves nothing to judge: payments younger than ten minutes are not`);
  return {
    period: { since, until }, json: values.json, channelsOnly: values['channels-only'], execute: values.execute, selfTest: values['self-test'],
    tools: values.tools === undefined ? new Map<string, string>() : toolsIn(values.tools),
  };
}

/** A time without a zone would mean something else on every machine. */
function timeOf(value: string): number {
  const time = /^\d{4}-\d\d-\d\d(T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d))?$/.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) throw new Error('--since takes a date, or a time with its zone: 2026-06-01 or 2026-06-01T00:00:00Z');
  return time;
}

function toolsIn(file: string): Map<string, string> {
  const named = Object.entries(JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>);
  const wrong = named.find(([, tool]) => !isDiscoverableTool(tool));
  if (wrong) throw new Error(`--tools gives ${wrong[0]} the tool ${wrong[1]}, a name the ledger does not use`);
  return new Map(named.map(([ref, tool]) => [ref.toLowerCase(), tool]));
}

// ───────────────────────────────────────────── the report ─────────────────────────────────────────────

/** Atomic units, summed. */
const total = (items: Array<{ amount: number; ours: boolean }>) => {
  const part = (some: typeof items) => ({ count: some.length, amount: some.reduce((sum, i) => sum + i.amount, 0) });
  return { ...part(items), ours: part(items.filter((i) => i.ours)), outside: part(items.filter((i) => !i.ours)) };
};

/** One difference: the payment as its channel tells it, and the row as the ledger does. */
function difference({ names, payment, row }: Finding) {
  const said = row && {
    rail: row.rail, state: row.state, amount: Number(row.amount), payer: row.payer, nonce: row.nonce, ref: row.ref, tool: row.tool,
    created_at: Number.isNaN(row.createdAt) ? null : new Date(row.createdAt).toISOString(),
  };
  return {
    names, rail: payment?.rail ?? row!.rail, paid_at: payment?.paidAt.toISOString() ?? null, payer: payment?.payer ?? row!.payer,
    amount: Number(payment?.amount ?? row!.amount), nonce: payment?.nonce ?? row!.nonce, ref: payment?.ref ?? row!.ref, row: said ?? null,
  };
}

type Report = Awaited<ReturnType<typeof readAndCompare>>;

/** Read the ledger and every channel, compare; with `--execute`, correct and compare again. */
async function readAndCompare({ period, channelsOnly, execute, tools }: Flags, limits: Limits) {
  const problems: string[] = [];
  const attempt = async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await work();
    } catch (err) {
      problems.push(words(err));
      return undefined;
    }
  };

  // The ledger first. It is the quick one to fail, and opening Postgres starts a check of every table that would
  // still be running, and complain about the closed connection after the verdict, if the read came last.
  let rows = channelsOnly ? undefined : await attempt(readLedger);
  const live = await attempt(() => liveChannels(limits));
  const records = live ? await readChannels(live.channels, period, limits) : [];
  problems.push(...records.flatMap((r) => (r.problem ? [`${r.channel.rail}: ${r.problem}`] : [])));
  const payments = records.flatMap((r) => r.payments).sort((a, b) => a.paidAt.getTime() - b.paidAt.getTime());
  const judged = payments.filter((p) => inPeriod(p.paidAt.getTime(), period));

  const compare = (): Comparison | undefined => {
    if (!rows) return undefined;
    const comparison = compareLedger(payments, rows, period);
    const unread = unreadRails(records);
    const blind = comparison.unexplained.find((row) => unread.includes(row.rail));
    if (blind && problems.length === 0) problems.push(`the ledger has rows on ${blind.rail}, and no channel offers it, so nobody can say who paid`);
    return comparison;
  };
  let comparison = compare();
  let corrections: Correction[] = [];
  if (execute && comparison && problems.length === 0) {
    corrections = await correctLedger(comparison.findings, tools);
    rows = await attempt(readLedger);
    comparison = compare();
  }

  const rails = [...new Set([...LEDGER_RAILS, ...(comparison?.rows ?? []).map((row) => row.rail)])].map((rail) => {
    const read = records.filter((r) => r.channel.rail === rail && !r.problem);
    const add = (part: 'opening' | 'in' | 'out' | 'closing') => Number(read.reduce((sum, r) => sum + r[part], 0n));
    return [rail, {
      channel: read.length === 0 ? null
        : total(judged.filter((p) => p.rail === rail).map((p) => ({ amount: Number(p.amount), ours: isOperatorWallet(p.payer) }))),
      ledger: comparison === undefined ? null
        : total(comparison.rows.filter((r) => r.rail === rail && saysPaid(r)).map((r) => ({ amount: Number(r.amount), ours: r.state === 'OPERATOR' }))),
      balance: read.length === 0 ? null : { opening: add('opening'), in: add('in'), out: add('out'), closing: add('closing') },
      basis: read.map((r) => `${truncateWallet(r.channel.payTo)}, ${r.basis}`).join('; '),
    }] as const;
  });
  const unpaid: Record<string, number> = {};
  for (const row of comparison?.unexplained ?? []) if (!saysPaid(row)) unpaid[row.state] = (unpaid[row.state] ?? 0) + 1;
  const findings = problems.length === 0 ? comparison?.findings : undefined;
  return {
    verdict: (problems.length > 0 ? 'INDETERMINATE' : findings?.length ? 'FAIL' : 'PASS') as Verdict,
    since: period.since === undefined ? null : new Date(period.since).toISOString(),
    until: new Date(period.until).toISOString(),
    addresses: live?.source ?? null,
    ledger: comparison ? { backend: process.env.DATABASE_URL ? 'postgres' : 'sqlite', rows: comparison.rows.length } : null,
    rails: Object.fromEntries(rails),
    payments: judged.map((p) => ({
      rail: p.rail, paid_at: p.paidAt.toISOString(), payer: p.payer, amount: Number(p.amount), nonce: p.nonce, ref: p.ref, ours: isOperatorWallet(p.payer),
    })),
    differences: findings?.map(difference) ?? null,
    unpaid_rows: unpaid,
    too_new: payments.filter((p) => p.paidAt.getTime() > period.until).length,
    written: corrections.filter((c) => !c.failed).length,
    corrections: corrections.map(({ finding, failed }) => ({ ...difference(finding), outcome: failed ? `not written: ${failed}` : 'written' })),
    problems,
  };
}

/** The same report for a person: wallets shortened, references whole. */
function print(r: Report): void {
  const say = (line: string) => console.log(line);
  const sums = (t: ReturnType<typeof total> | null) => (t === null ? 'not read'
    : `${t.count} = ${t.amount} (ours ${t.ours.count} = ${t.ours.amount}, outside ${t.outside.count} = ${t.outside.amount})`);
  const told = (d: ReturnType<typeof difference>) => {
    const row = d.row && `the row says ${d.row.rail} ${d.row.state} ${d.row.amount}, payer ${truncateWallet(d.row.payer) || 'none'}, ref ${d.row.ref ?? 'none'}, ${d.row.tool} ${d.row.created_at}`;
    return `  ${d.names.join(' + ')} · ${d.rail} ${d.paid_at ?? 'no payment'} ${truncateWallet(d.payer)} ${d.amount} ref ${d.ref ?? 'none'} nonce ${d.nonce.slice(0, 14)}…${row ? ` · ${row}` : ''}`;
  };

  say(`[x402-channel-record] payments from ${r.since ?? 'the first'} to ${r.until} · addresses from ${r.addresses ?? 'nowhere'} · atomic units, 1000000 = $1`);
  for (const [rail, { channel, ledger, balance, basis }] of Object.entries(r.rails)) {
    say(`  ${rail.padEnd(15)} channel ${sums(channel)} · ledger ${sums(ledger)}`);
    if (balance) say(`  ${''.padEnd(15)} ${balance.opening} + ${balance.in} in − ${balance.out} out = ${balance.closing} · ${basis}`);
  }
  for (const c of r.corrections) say(`${told(c)} → ${c.outcome}`);
  if (r.corrections.length > 0) say(`[x402-channel-record] ${r.written} of ${r.corrections.length} written. Compared again:`);
  for (const d of r.differences ?? []) say(told(d));
  for (const problem of r.problems) say(`  could not be read · ${problem}`);
  const unpaid = Object.entries(r.unpaid_rows).map(([state, n]) => `${state} ${n}`).join(', ');
  const against = r.ledger ? `${r.ledger.rows} ledger rows (${r.ledger.backend}), unpaid claims: ${unpaid || 'none'}` : 'the ledger was not read';
  say(`[x402-channel-record] ${r.payments.length} payments · ${against} · ${r.differences?.length ?? 'no'} differences${r.differences ? '' : ' looked for'} · ${r.too_new} payments too new to judge`);
}

if (require.main === module) {
  void runScript('x402-channel-record', () => main(), { watchdogMs: 15 * 60_000 });
}
