// AOE-LIVE-LOOP-W1 — what tests/unit/aoe-loop-cron.test.ts runs in the container's place: the real `loopRun` on a clock
// after the seal, bound to the fixture ρ̂ (gate-self-test.ts), with a store that does not open. So a right ρ̂ gets as far
// as the store, and a missing or a wrong one is refused before it, as on signal-1.
import { argOf } from '../../../src/scripts/expectancy/ceiling/ceiling-pass.js';
import { loopRun } from '../../../src/scripts/expectancy/loop/loop-run.js';
import { FX_FRAME, LOOP_G, LOOP_R, fxNow } from '../../../src/scripts/expectancy/loop/loop-self-test.js';

const argv = process.argv.slice(2);
void loopRun({
  nowMs: fxNow(31), R: LOOP_R, G: LOOP_G, frame: FX_FRAME, rhoFile: argOf('--rho', argv) ?? '', capture: argOf('--capture', argv) ?? '',
  open: async () => { throw new Error('the fixture has no store'); }, log: (l) => console.log(l),
}).then((r) => { process.exitCode = r.code; });
