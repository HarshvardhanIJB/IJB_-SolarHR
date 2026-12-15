import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq } from '@solarhr/db/orm';
import { payrollLedgerMappings } from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { saveMapping } from '@solarhr/module-payroll-outputs';
import { removeStoryLedgerMappings } from './testing';

/*
 * The browser story of WP-39 maps four keys to ledgers of its own from 1 January 2027. Saving a
 * mapping ends the open one of the same key the day before; removing the story's mappings must give
 * that open end back and touch nothing else: not a mapping with a later one after it, not another
 * key. (Only the whole browser chain would otherwise show it.)
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('removing a test story’s ledger mappings (database)', () => {
  let t: SeededTestDatabase;
  const save = (key: string, ledger: string, effectiveFrom: string) =>
    withScope(t.client.db, systemActor(t.orgId), (s) =>
      saveMapping(s, {
        key,
        ledger,
        splitDepartment: false,
        splitCostCentre: false,
        effectiveFrom,
      }),
    );
  const rows = (key: string) =>
    t.client.db
      .select({
        ledger: payrollLedgerMappings.ledgerName,
        from: payrollLedgerMappings.effectiveFrom,
        to: payrollLedgerMappings.effectiveTo,
      })
      .from(payrollLedgerMappings)
      .where(and(eq(payrollLedgerMappings.orgId, t.orgId), eq(payrollLedgerMappings.key, key)))
      .orderBy(asc(payrollLedgerMappings.effectiveFrom));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 300_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('gives back the open end the story ended, and nothing else', async () => {
    // Another package's mappings (invented), before the story runs.
    await save('tds', 'TDS payable (other lane)', '2026-01-01');
    await save('net_payable', 'Salaries payable (other lane)', '2026-04-01');
    // A key the story does not map, ended on the same day by a mapping that stays.
    await save('pf_employer', 'PF payable (old)', '2026-04-01');
    await save('pf_employer', 'PF payable (new)', '2027-01-01');
    // The story's own, from 1 January 2027: they end the other lane's open mappings on 31 December.
    for (const key of ['tds', 'net_payable'])
      await save(key, `${key === 'tds' ? 'TDS' : 'Salaries'} payable Demo-Fnf`, '2027-01-01');
    expect(await rows('tds')).toEqual([
      { ledger: 'TDS payable (other lane)', from: '2026-01-01', to: '2026-12-31' },
      { ledger: 'TDS payable Demo-Fnf', from: '2027-01-01', to: null },
    ]);
    // A later mapping of the other lane after the story's (it must keep its predecessor ended).
    await save('net_payable', 'Salaries payable (later)', '2027-03-01');

    await removeStoryLedgerMappings(t.client.db, {
      orgId: t.orgId,
      ledgerLike: '% Demo-Fnf',
      keys: ['tds', 'net_payable'],
      from: '2027-01-01',
    });

    // Reopened: nothing follows it now.
    expect(await rows('tds')).toEqual([
      { ledger: 'TDS payable (other lane)', from: '2026-01-01', to: null },
    ]);
    // Not reopened: a later mapping follows it, and the later one is untouched.
    expect(await rows('net_payable')).toEqual([
      { ledger: 'Salaries payable (other lane)', from: '2026-04-01', to: '2026-12-31' },
      { ledger: 'Salaries payable (later)', from: '2027-03-01', to: null },
    ]);
    // Another key, even one ended on the same day, is not the story's to change.
    expect(await rows('pf_employer')).toEqual([
      { ledger: 'PF payable (old)', from: '2026-04-01', to: '2026-12-31' },
      { ledger: 'PF payable (new)', from: '2027-01-01', to: null },
    ]);
    // Running it again changes nothing.
    await removeStoryLedgerMappings(t.client.db, {
      orgId: t.orgId,
      ledgerLike: '% Demo-Fnf',
      keys: ['tds', 'net_payable'],
      from: '2027-01-01',
    });
    expect(await rows('tds')).toEqual([
      { ledger: 'TDS payable (other lane)', from: '2026-01-01', to: null },
    ]);
  });
});
