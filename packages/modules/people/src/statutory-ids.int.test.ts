import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, rolePermissions } from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  NotFoundError,
  ValidationError,
  withScope,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { proposeIdentifier, registerPeopleModule, revealStatutoryIds } from './index';
import {
  addStaffUser,
  createSeededTestDatabase,
  seatPerson,
  type SeededTestDatabase,
} from './testing';

registerPeopleModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('UAN and ESI numbers for a set of people (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);
  const isha = () => seatPerson(t, 'POS-0008'); // finance, DHE
  const tarun = () => seatPerson(t, 'POS-0011'); // projects, DHP: no numbers
  const UAN = '100200300400';
  const ESIC = '5566778899';
  const reason = 'PF return file, test run';

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    for (const [kind, value] of [
      ['uan', UAN],
      ['esic', ESIC],
    ] as const) {
      const proposed = await as('hrexec', (s) =>
        proposeIdentifier(s, isha(), { kind, value, effectiveFrom: '2026-04-01' }),
      );
      await as('hradmin', (s) => approveRequest(s, proposed.approvalRequestId));
    }
    await t.client.db.insert(rolePermissions).values({
      orgId: t.orgId,
      roleId: t.id('role:payroll'),
      permission: 'people.statutory_id.read',
    });
  });
  afterAll(() => t?.drop());

  it('needs its own permission', async () => {
    expect(
      await errorOf(
        as('hradmin', (s) =>
          revealStatutoryIds(s, { personIds: [isha()], onDate: '2026-08-31', reason }),
        ),
      ),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('gives the numbers of everyone asked for in one call, shows who has none, and audits once without a value', async () => {
    const before = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'reveal_statutory_ids'));
    const result = await as('payroll', (s) =>
      revealStatutoryIds(s, { personIds: [isha(), tarun()], onDate: '2026-08-31', reason }),
    );
    expect(result.ids.find((x) => x.personId === isha())).toEqual({
      personId: isha(),
      uan: UAN,
      esic: ESIC,
    });
    expect(result.ids.find((x) => x.personId === tarun())).toEqual({
      personId: tarun(),
      uan: null,
      esic: null,
    });
    const entries = (
      await t.client.db.select().from(auditLog).where(eq(auditLog.action, 'reveal_statutory_ids'))
    ).slice(before.length);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.metadata).toMatchObject({ people: 2, uan: 1, esic: 1, reason });
    const text = JSON.stringify(
      await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.orgId, t.orgId))),
      (_k, v) => (typeof v === 'bigint' ? v.toString() : v),
    );
    expect(text).not.toContain(UAN);
    expect(text).not.toContain(ESIC);
  });

  it('does not give a number that was not in force on the date', async () => {
    const result = await as('payroll', (s) =>
      revealStatutoryIds(s, { personIds: [isha()], onDate: '2026-03-31', reason }),
    );
    expect(result.ids).toEqual([{ personId: isha(), uan: null, esic: null }]);
  });

  it('refuses the whole call when anyone is out of reach, and asks for a reason', async () => {
    const dhp = await addStaffUser(t, {
      name: 'Payroll for DHP only',
      role: 'payroll',
      scope: 'entity',
      ref: t.id('entity:DHP'),
      personId: null,
    });
    expect(
      await errorOf(
        withScope(t.client.db, dhp, (s) =>
          revealStatutoryIds(s, { personIds: [isha(), tarun()], onDate: '2026-08-31', reason }),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(
        as('payroll', (s) =>
          revealStatutoryIds(s, { personIds: [isha()], onDate: '2026-08-31', reason: 'x' }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
    expect(
      await errorOf(
        as('payroll', (s) =>
          revealStatutoryIds(s, { personIds: [], onDate: '2026-08-31', reason }),
        ),
      ),
    ).toBeInstanceOf(ValidationError);
  });
});
