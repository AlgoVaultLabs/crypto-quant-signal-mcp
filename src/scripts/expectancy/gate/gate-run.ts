// expectancy/gate/gate-run.ts — AOE-CONDITION-GATE-W1 (ARC-AOE-AUTOTUNE T7): the promotion gate's entry point.
//
// T10 runs one round over a JSON input file; the gate itself is pure (gate-round.ts `gateRound`):
//   --input FILE   the round: { round, timeMs, conditions, cells, trades, scores, ledger, spreads } (gate-round.ts
//                  GateInput without `rho`)
//   --rho FILE     T4's registered ρ̂ file (bench-pass.ts `rhoArgRefusal`: its window, source and sha256)
//   --out FILE     where a DECIDED round's { decisions, ledger } JSON is written; nothing is written otherwise
//   --self-test    the token's and the rounds' two-way self-test (CONDITION_GATE_SELFTEST=PASS|FAIL)
// The round runs under the shipped bench-spec.ts REGISTERED and gate-spec.ts GATE_REGISTERED only: no argument
// reaches another registration. One CONDITION_GATE_VERDICT=DECIDED|INDETERMINATE line, last; exit 0 only on DECIDED
// with at least one cell judged (gate-round.ts `gateTokenOf`). Anything thrown is INDETERMINATE, exit 3.
import fs from 'node:fs';
import { runScript } from '../../../lib/script-lifecycle.js';
import { rhoArgRefusal } from '../bench/bench-pass.js';
import { REGISTERED } from '../bench/bench-spec.js';
import { argOf } from '../ceiling/ceiling-pass.js';
import { gateRound, gateTokenOf, type GateInput } from './gate-round.js';
import { gateSelfTest } from './gate-self-test.js';
import { GATE_REGISTERED, TOKEN } from './gate-spec.js';

async function main(): Promise<number> {
  try {
    return run(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.stack : String(e));
    console.log(`${TOKEN}=INDETERMINATE — a thrown error: ${e instanceof Error ? e.message : String(e)}; nothing recorded`);
    return 3;
  }
}

function run(argv: readonly string[]): number {
  const ind = (why: string): number => { console.log(`${TOKEN}=INDETERMINATE — ${why}; nothing recorded`); return 3; };
  if (argv.includes('--self-test')) {
    const t = gateSelfTest();
    for (const l of t.lines) console.log(l);
    console.log(`CONDITION_GATE_SELFTEST=${t.ok ? 'PASS' : 'FAIL'}`);
    return t.ok ? 0 : 1;
  }
  const known = new Set(['--input', '--rho', '--out']);
  for (let i = 0; i < argv.length; i += 2) if (!known.has(argv[i])) return ind(`unknown argument ${argv[i]} (${[...known].join(' ')} | --self-test)`);
  const inputFile = argOf('--input', argv), rhoFile = argOf('--rho', argv), outFile = argOf('--out', argv);
  if (!inputFile || !outFile) return ind('--input FILE and --out FILE are required');
  if (REGISTERED === null) return ind('no T4 registration (bench-spec.ts REGISTERED is null)');
  const why = rhoArgRefusal(rhoFile ?? '', REGISTERED);
  if (why !== null) return ind(why);
  const raw = JSON.parse(fs.readFileSync(inputFile, 'utf8')) as Omit<GateInput, 'rho'> & { rho?: unknown };
  if (raw === null || typeof raw !== 'object' || 'rho' in raw) return ind(`${inputFile}: not a round object without \`rho\` (ρ̂ comes from --rho only)`);
  const r = gateRound({ ...raw, rho: fs.readFileSync(rhoFile as string, 'utf8') }, { R: REGISTERED, G: GATE_REGISTERED });
  const t = gateTokenOf(r);
  if (t.code === 0) fs.writeFileSync(outFile, `${JSON.stringify({ decisions: r.decisions, ledger: r.ledger }, null, 1)}\n`);
  console.log(t.line);
  return t.code;
}

if (require.main === module) void runScript('condition-gate', main);
