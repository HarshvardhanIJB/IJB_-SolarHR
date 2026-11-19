import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sequenceFormats } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { systemActor } from '../access/actor';
import { withScope } from '../access/scope';
import { NotFoundError } from '../errors';
import { nextNumber } from './sequences';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('number sequences (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());

  it('never hands out the same number under concurrency', async () => {
    const legalEntityId = t.id('entity:DHE');
    const results = await Promise.all(
      Array.from({ length: 40 }, () =>
        t.client.db.transaction((tx) =>
          nextNumber(tx, {
            orgId: t.orgId,
            kind: 'requisition',
            legalEntityId,
            onDate: '2026-11-19',
          }),
        ),
      ),
    );
    const values = results.map((r) => Number(r.value)).sort((a, b) => a - b);
    expect(values).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(new Set(results.map((r) => r.formatted)).size).toBe(40);
    expect(results.map((r) => r.formatted)).toContain('REQ/DHE/26-27/0040');
  });

  it('counts per entity and resets per financial year', async () => {
    const next = (legalEntityId: string, onDate: string) =>
      t.client.db.transaction((tx) =>
        nextNumber(tx, { orgId: t.orgId, kind: 'offer', legalEntityId, onDate }),
      );
    expect((await next(t.id('entity:DHE'), '2027-03-31')).formatted).toBe('OFR/DHE/26-27/0001');
    expect((await next(t.id('entity:DHE'), '2027-03-31')).formatted).toBe('OFR/DHE/26-27/0002');
    expect((await next(t.id('entity:DHP'), '2027-03-31')).formatted).toBe('OFR/DHP/26-27/0001');
    expect((await next(t.id('entity:DHE'), '2027-04-01')).formatted).toBe('OFR/DHE/27-28/0001');
  });

  it('releases a number when the creating transaction rolls back', async () => {
    const run = (fail: boolean) =>
      t.client.db.transaction(async (tx) => {
        const n = await nextNumber(tx, {
          orgId: t.orgId,
          kind: 'employee_code',
          legalEntityId: t.id('entity:DHP'),
          onDate: '2026-11-19',
        });
        if (fail) throw new Error('rollback');
        return n.formatted;
      });
    expect(await run(false)).toBe('DHP0001');
    await expect(run(true)).rejects.toThrow('rollback');
    expect(await run(false)).toBe('DHP0002');
  });

  it('works inside a scoped transaction and prefers an entity-specific format', async () => {
    await t.client.db.insert(sequenceFormats).values({
      orgId: t.orgId,
      legalEntityId: t.id('entity:DHP'),
      kind: 'voucher',
      template: 'DHP-EXP-{YYYY}-{SEQ:3}',
      reset: 'yearly',
      yearStartMonth: 1,
    });
    const result = await withScope(t.client.db, systemActor(t.orgId), (s) =>
      nextNumber(s.tx, {
        orgId: t.orgId,
        kind: 'voucher',
        legalEntityId: t.id('entity:DHP'),
        onDate: '2026-11-19',
      }),
    );
    expect(result.formatted).toBe('DHP-EXP-2026-001');
    await expect(
      nextNumber(t.client.db, {
        orgId: t.orgId,
        kind: 'unknown',
        legalEntityId: null,
        onDate: '2026-11-19',
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
