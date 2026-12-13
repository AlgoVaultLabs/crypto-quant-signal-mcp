// expectancy/registry/nightly-worker.ts — AOE-CONDITION-NIGHTLY-W1 (T12): the child process of nightly-pool.ts
// `processPool`. It runs the nightly's tasks (nightly-tasks.ts) one at a time, under the heap cap its parent forks it
// with, and exits when its parent disconnects.
import { serveWorker } from './nightly-pool.js';

serveWorker(process);
