// expectancy/evolve/evolve-rounds.ts — AOE-CONDITION-EVOLVE-W1: every recorded round's figure-free output, as code.
//
// One entry per round: its run id, its frame map (the gate cells and their incumbents, ids only) and its queue,
// copied byte for byte from the round's queue.json (evolve-pass.ts) and checked against it by sha256 in the vault
// round record. evolve-queue.ts inserts a round's queue from here at the landed SHA. No figure: ids and dials only.
import type { RoundQueue } from './evolve-queue.js';

export const ROUND_QUEUES: readonly RoundQueue[] = Object.freeze([
  // round 1 — AOE-CONDITION-EVOLVE-W1 CH2, aoe-1 at e530084d, two runs byte-equal; queue.json sha256
  // 4e0ba0a1a796c9b4480a1979a6f7e69593f79e8ee540f327eb5aa9d79be38f48 (vault audits/AOE-CONDITION-EVOLVE-W1-round-1.md)
  {
    round: 1, runId: 'evolve-r0001',
    frame: [
      { venue: 'BINANCE', tf: '1m', servedSide: 'long', bracket: 'S4@72h', incumbentId: '5537e1c9c35403a401d1d59213a09d593bea029500332919fe732787064621a2' },
      { venue: 'BINANCE', tf: '1m', servedSide: 'short', bracket: 'S8@0.5h', incumbentId: 'fa87af4365c93d915556821a9d585ca0cca58826074a3d393441715ce1cfac04' },
      { venue: 'BINANCE', tf: '3m', servedSide: 'long', bracket: 'S4@0.5h', incumbentId: '8db5e6cbde9fcf11ae41fc45ee33c6f0d2e591287dbe9f439a47b9b5cbd3fb28' },
      { venue: 'BINANCE', tf: '3m', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: 'e7a5db1be94cdb8d1c189b66cc12d7eda664a807a033bcdd6c9dc14569b13fff' },
      { venue: 'BINANCE', tf: '5m', servedSide: 'long', bracket: 'S7@72h', incumbentId: 'da6afde8851145fc82dddb4a0072ef9842dc5ed9d81375fefcab3f03fca970cf' },
      { venue: 'BINANCE', tf: '5m', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: '9d7adf596d4c8846228f56146f396a6916ad796f68191a5f5d8ad650deaec3aa' },
      { venue: 'BINANCE', tf: '15m', servedSide: 'long', bracket: 'S4@0.5h', incumbentId: '60ccbacb518ef52ca97b4d9e063501f0262474e7c65df09bde86fa6ca2d1cbc9' },
      { venue: 'BINANCE', tf: '15m', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: '3de9b14350ac6a37343d408beb01ebe1e659a5aff286d410fe0e46aaa8b9a2f4' },
      { venue: 'BINANCE', tf: '30m', servedSide: 'long', bracket: 'S4@0.5h', incumbentId: 'c9488ccbe0e53b1c1b354e0d9db37a60d2410f132f28dabdb720cd7f43ee9d1e' },
      { venue: 'BINANCE', tf: '30m', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: '418dca1f83b1d44590ac8ddb4ae72a7850b514e1bf7a615278249e0c722395b9' },
      { venue: 'BINANCE', tf: '1h', servedSide: 'long', bracket: 'S4@0.5h', incumbentId: 'b89b0b8320a6a22f19632e03b553ab45f208a018b2131861235a62133f506d5c' },
      { venue: 'BINANCE', tf: '1h', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: '66f6b252396a1ae7704b97ecd90216e035d3fbb640778ca09e514c387a97d851' },
      { venue: 'BINANCE', tf: '2h', servedSide: 'long', bracket: 'S7@72h', incumbentId: '603e22348e0042cc2cacea5f7b122eeee1d4baddfceaa482b793f56237046246' },
      { venue: 'BINANCE', tf: '2h', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: '50d8e76f4276ef158513ed2637228e8138c3ec4d2cde62a435a97fde0515a096' },
      { venue: 'BINANCE', tf: '4h', servedSide: 'long', bracket: 'S9@72h', incumbentId: 'dedcccade788b8e1782e88565e917c580f479d7a79327bf7b5bf049cd1a44b2d' },
      { venue: 'BINANCE', tf: '4h', servedSide: 'short', bracket: 'S4@0.5h', incumbentId: 'a781508faa4fef460493d3afb2bb0bd5b7a55513869fb6a0505e2759645ae49e' },
      { venue: 'BINANCE', tf: '8h', servedSide: 'long', bracket: 'S9@72h', incumbentId: '0c66b006ecb2a57b3ef19c9450397b495ccb2c3c0666ba516957c0302243c0c7' },
      { venue: 'BINANCE', tf: '8h', servedSide: 'short', bracket: 'S9@24h', incumbentId: '08721c54d364b2c835230bccd9934dea598daf585eb7c99019b1051c1debb503' },
      { venue: 'BINANCE', tf: '12h', servedSide: 'long', bracket: 'S9@72h', incumbentId: '34ba41dc7b6007dc7394978da5183288f81c91821690608c29e77b4c16cdadd3' },
      { venue: 'BINANCE', tf: '12h', servedSide: 'short', bracket: 'S9@8h', incumbentId: '14f04934e5d6548a3b76a6d423856d15b66e98c7f8f04b7adcf907aafb0b751c' },
    ],
    queue: [
      { conditionId: '8102960a7102c4226590b24c0d4651941cb92dfca2039b801c6d9ad42ab0ab90', parentId: '50d8e76f4276ef158513ed2637228e8138c3ec4d2cde62a435a97fde0515a096', venue: 'BINANCE', tf: '2h', servedSide: 'short', bracket: 'S4@0.5h', dial: 'sideRule', sideRule: 'fade', regime: 'any', floor: 52 },
    ],
  },
]);
