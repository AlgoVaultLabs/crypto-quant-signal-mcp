/**
 * OPS-BACKUP-SOURCE-STATE-W2: a container a backup still reads may not be stopped on purpose
 * without anybody noticing.
 *
 * WHY. `aoe-redis` was stopped as a ruled decision and moved to `acknowledged_containers`. The
 * ruling was right, every gate was green, and the next scheduled backup broke: it read that
 * container live, and nothing tied the ruling to its reader. Each laptop backup row in the
 * monitoring inventory now declares the containers it reads (`backup_sources`), and this file
 * checks that declaration against the boot contract on every change to either one.
 *
 * WHAT IT CANNOT SEE. The backup configs live outside this repo, so a source added to a config
 * without its row goes unseen here. The engine covers that end: it reports the source by name.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const INVENTORY = path.join(ROOT, 'ops/monitoring/monitoring-inventory.json');
const CONTRACT = path.join(ROOT, 'ops/monitoring/boot-contract.json');

type Source = { container: string; container_host: string; type: string; at_rest: boolean };
type Row = { id: string; artifact?: string; backup_sources?: Source[] };
type Contract = {
  hosts: Record<string, { containers: string[]; acknowledged_containers?: { container: string; reason: string }[] }>;
};

const ENGINE = 'backup_engine.sh';
const EXPECTED_IDS = ['laptop-backup-aoe', 'laptop-backup-algovault'];

/** Every way a declared backup source contradicts the boot contract, as `row · container · reason`. */
function backupSourceViolations(rows: Row[], contract: Contract): string[] {
  const out: string[] = [];
  const backups = rows.filter((r) => (r.artifact ?? '').endsWith(ENGINE));
  // Vacuity: with no row to check, "no violations" would mean "looked at nothing".
  for (const id of EXPECTED_IDS) {
    if (!backups.some((r) => r.id === id)) out.push(`${id} · - · no inventory row with this id runs ${ENGINE}`);
  }
  for (const r of backups) {
    const sources = Array.isArray(r.backup_sources) ? r.backup_sources : [];
    if (sources.length === 0) out.push(`${r.id} · - · backup_sources is missing or empty`);
    for (const s of sources) {
      const say = (reason: string) => out.push(`${r.id} · ${s.container} · ${reason}`);
      const host = contract.hosts[s.container_host];
      if (typeof s.at_rest !== 'boolean') {
        say('at_rest must be true or false');
      } else if (!host) {
        say(`container_host "${s.container_host}" is not in the boot contract`);
      } else if (!host.containers.includes(s.container)) {
        if (!(host.acknowledged_containers ?? []).some((a) => a.container === s.container)) {
          say(`not declared for ${s.container_host} in the boot contract: a typo, or a container nobody ruled on`);
        } else if (!s.at_rest) {
          say('may be stopped, and the backup can only read it running: keep the container running, or give the backup an at-rest read first');
        }
      }
    }
  }
  return out;
}

const committedRows = (JSON.parse(readFileSync(INVENTORY, 'utf8')) as { artifacts: Row[] }).artifacts;
const committedContract = JSON.parse(readFileSync(CONTRACT, 'utf8')) as Contract;

const REDIS = 'aoe-redis';
const POSTGRES = 'crypto-quant-signal-mcp-postgres-1';

/**
 * Two rows and a contract that agree, then one change. Fixed here and not taken from the committed
 * files: a real contradiction then turns exactly one test red, the one that reads those files, and
 * a later ruling cannot break a case that only describes the rule.
 */
function violationsAfter(change: (rows: Row[], contract: Contract) => void): string[] {
  const artifact = `external:backup-framework/bin/${ENGINE}`;
  const rows: Row[] = [
    { id: 'some-other-artifact', artifact: 'ops/cron/some-other-artifact.sh' },
    { id: 'laptop-backup-aoe', artifact, backup_sources: [{ container: REDIS, container_host: 'aoe-1', type: 'redis', at_rest: true }] },
    { id: 'laptop-backup-algovault', artifact, backup_sources: [{ container: POSTGRES, container_host: 'signal-1', type: 'postgres', at_rest: false }] },
  ];
  const contract: Contract = {
    hosts: {
      'aoe-1': { containers: [], acknowledged_containers: [{ container: REDIS, reason: 'stopped on purpose' }] },
      'signal-1': { containers: [POSTGRES] },
    },
  };
  change(rows, contract);
  return backupSourceViolations(rows, contract);
}
const row = (rows: Row[], id: string): Row => rows.find((r) => r.id === id)!;
const source = (rows: Row[], id: string): Source => row(rows, id).backup_sources![0];

describe('backup sources: the committed rows agree with the boot contract', () => {
  it('no declared source contradicts the contract', () => {
    expect(backupSourceViolations(committedRows, committedContract)).toEqual([]);
  });
});

describe('backup sources: each contradiction is named, and only that one', () => {
  it('the fixture itself has none, so every case below owes its violation to its one change', () => {
    expect(violationsAfter(() => {})).toEqual([]);
  });

  it('a container ruled stoppable, whose backup can only read it running', () => {
    const got = violationsAfter((rows) => { source(rows, 'laptop-backup-aoe').at_rest = false; });
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^laptop-backup-aoe · aoe-redis · /);
    expect(got[0]).toContain('keep the container running, or give the backup an at-rest read first');
  });

  it('a must-survive container that a later ruling lets stop', () => {
    const got = violationsAfter((_rows, contract) => {
      const host = contract.hosts['signal-1'];
      host.containers = host.containers.filter((c) => c !== POSTGRES);
      host.acknowledged_containers = [...(host.acknowledged_containers ?? []), { container: POSTGRES, reason: 'stopped on purpose' }];
    });
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`laptop-backup-algovault · ${POSTGRES} · `);
    expect(got[0]).toContain('give the backup an at-rest read first');
  });

  it.each([true, false])('a container in neither list, with at_rest %s', (atRest) => {
    const got = violationsAfter((rows) => {
      Object.assign(source(rows, 'laptop-backup-aoe'), { container: 'aoe-redsi', at_rest: atRest });
    });
    expect(got).toHaveLength(1);
    expect(got[0]).toMatch(/^laptop-backup-aoe · aoe-redsi · not declared for aoe-1/);
  });

  it('a host the contract does not know', () => {
    const got = violationsAfter((rows) => { source(rows, 'laptop-backup-aoe').container_host = 'aoe-9'; });
    expect(got).toEqual([`laptop-backup-aoe · ${REDIS} · container_host "aoe-9" is not in the boot contract`]);
  });

  it('an at_rest that is not a boolean', () => {
    const got = violationsAfter((rows) => {
      Object.assign(source(rows, 'laptop-backup-aoe'), { at_rest: 'yes' });
    });
    expect(got).toEqual([`laptop-backup-aoe · ${REDIS} · at_rest must be true or false`]);
  });
});

describe('backup sources: an empty check is never a pass', () => {
  it('no inventory rows at all: both expected rows are reported', () => {
    expect(violationsAfter((rows) => { rows.length = 0; })).toHaveLength(EXPECTED_IDS.length);
  });

  it.each(EXPECTED_IDS)('%s gone from the inventory', (id) => {
    const got = violationsAfter((rows) => { rows.splice(rows.indexOf(row(rows, id)), 1); });
    expect(got).toHaveLength(1);
    expect(got[0]).toContain(`${id} · - · no inventory row`);
  });

  it.each(EXPECTED_IDS)('%s without any declared source', (id) => {
    for (const change of [
      (r: Row) => { r.backup_sources = []; },
      (r: Row) => { delete r.backup_sources; },
    ]) {
      expect(violationsAfter((rows) => change(row(rows, id)))).toEqual([`${id} · - · backup_sources is missing or empty`]);
    }
  });
});
