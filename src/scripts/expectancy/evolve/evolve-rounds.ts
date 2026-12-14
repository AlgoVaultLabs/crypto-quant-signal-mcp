// expectancy/evolve/evolve-rounds.ts — AOE-CONDITION-EVOLVE-W1: every recorded round's figure-free output, as code.
//
// One entry per round: its run id, its frame map (the gate cells and their incumbents, ids only) and its queue,
// copied byte for byte from the round's queue.json (evolve-pass.ts) and checked against it by sha256 in the vault
// round record. evolve-queue.ts inserts a round's queue from here at the landed SHA. No figure: ids and dials only.
import type { RoundQueue } from './evolve-queue.js';

export const ROUND_QUEUES: readonly RoundQueue[] = Object.freeze([]);
