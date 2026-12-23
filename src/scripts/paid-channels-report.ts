/**
 * paid-channels-report: who paid us, is our table right, and does each site still list us?
 * (OPS-PAID-CHANNELS-REPORT-W1 CH1)
 *
 * The daily run is `ops/cron/paid-channels-report.sh`. By hand, where it writes nothing:
 *
 *   docker exec <app container> node /app/dist/scripts/paid-channels-report.js [flags]
 *
 *   --execute         correct our payments table from what the channels say, at most 20 rows a run
 *   --history <file>  the records of earlier runs, a line each, oldest first: what is gone, and what is up
 *   --self-test       prove on planted days and tables that each finding can be made. No network, no table
 *
 * `PAID_CHANNELS_RECORD=` holds the record. Gate on the last line, `PAID_CHANNELS_REPORT_VERDICT=`:
 *   PASS           exit 0   every source was read, and the table says what the channels say
 *   FAIL           exit 1   the table differs from the channels, and this run did not mend it
 *   INDETERMINATE  exit 3   a source gave no answer; `unread` names it
 * A listing that is not as it should be is in `gaps`, and never a FAIL.
 */
import { parseArgs } from 'node:util';
import { judge, paidChannelsReport, selfTest as judgesRight, type PaidChannelsRecord } from '../lib/paid-channels.js';
import { runScript } from '../lib/script-lifecycle.js';
import { LIMITS, compareLedger, selfTest as comparesRight, type Correction, type Limits } from '../lib/x402-channel-record.js';
import { TOOL_UNATTRIBUTED } from '../lib/x402-idempotency-store.js';
import { isOperatorWallet, truncateWallet } from '../lib/x402-operator-wallets.js';

const EXIT = { PASS: 0, FAIL: 1, INDETERMINATE: 3 } as const;

/** Resolves to the exit code, and never rejects: a throw would exit 1, which says FAIL. */
export async function main(argv: string[] = process.argv.slice(2), limits: Limits = LIMITS): Promise<number> {
  let verdict: PaidChannelsRecord['verdict'] = 'INDETERMINATE';
  try {
    const { values: flags } = parseArgs({
      args: argv,
      options: { execute: { type: 'boolean', default: false }, history: { type: 'string' }, 'self-test': { type: 'boolean', default: false } },
    });
    if (flags['self-test']) {
      const wrong = [...judgesRight(judge), ...comparesRight(compareLedger)];
      for (const line of wrong) console.log(`  ${line}`);
      console.log(`PAID_CHANNELS_REPORT_SELFTEST_VERDICT=${wrong.length === 0 ? 'PASS' : 'FAIL'}`);
      return wrong.length === 0 ? EXIT.PASS : EXIT.FAIL;
    }
    const told = (done: Correction) => console.log(`[paid-channels-report] ${change(done)}`);
    const record = await paidChannelsReport({ execute: flags.execute, history: flags.history, told }, limits);
    for (const gap of record.gaps) console.log(`  gap · ${gap}`);
    for (const { key, say } of record.actions) console.log(`  act · ${key} · ${say}`);
    console.log(`PAID_CHANNELS_RECORD=${JSON.stringify(record)}`);
    verdict = record.verdict;
  } catch (err) {
    console.log(`[paid-channels-report] ${err instanceof Error ? err.message : String(err)}`);
  }
  console.log(`PAID_CHANNELS_REPORT_VERDICT=${verdict}`);
  return EXIT[verdict];
}

/** One row written, with all it takes to put it back: the nonce finds it. The wallet is shortened. */
function change({ finding: { payment, row }, failed }: Correction): string {
  const p = payment!;
  const said = (rail: string, state: string, amount: unknown, payer: string, ref: string | null, tool: string | null) =>
    `${rail} ${state} ${amount}, payer ${truncateWallet(payer) || 'none'}, ref ${ref ?? 'none'}, ${tool}`;
  const was = row ? said(row.rail, row.state, row.amount, row.payer, row.ref, row.tool) : 'no row';
  const now = said(p.rail, isOperatorWallet(p.payer) ? 'OPERATOR' : 'SETTLED', p.amount, p.payer, p.ref, row ? row.tool : TOOL_UNATTRIBUTED);
  return `${failed ? `not written, ${failed}` : 'written'}: nonce ${row?.nonce ?? p.nonce} was ${was}; now ${now}`;
}

if (require.main === module) {
  void runScript('paid-channels-report', () => main(), { watchdogMs: 15 * 60_000 });
}
