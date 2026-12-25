import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, orgs, type Database } from '@solarhr/db';
import { withScope } from '../access/scope';
import { approveRequest } from '../approvals/engine';
import { AccessDeniedError } from '../errors';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import {
  getOvertimeSetting,
  overtimeNotUsed,
  proposeOvertimeSetting,
  registerOpenOvertimeCheck,
  type OpenOvertime,
} from './overtime-setting';
// Registers the approval of company changes.
import './service';

/*
 * The switch "overtime is not used": proposed by one user, approved by another, refused while a
 * module still reports open overtime. The module here is a stand-in; period close reports the real
 * lines in its own tests.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('the overtime switch (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let open: OpenOvertime[] = [];
  const waiting: OpenOvertime = {
    kind: 'undecided',
    from: '2026-09-26',
    to: '2026-10-25',
    count: 2,
  };

  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db, await t.actor(key), work);
  const notUsed = () => as('hradmin', (s) => overtimeNotUsed(s.tx, s.actor.orgId));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    registerOpenOvertimeCheck(async () => open);
  });
  afterAll(async () => {
    await t?.drop();
  });

  it('is refused while overtime is open, when proposed and again when approved', async () => {
    open = [waiting];
    expect((await as('hradmin', (s) => getOvertimeSetting(s))).open).toEqual([waiting]);
    await expect(
      as('hradmin', (s) => proposeOvertimeSetting(s, { notUsed: true })),
    ).rejects.toThrow('errors.company.overtimeOpen');

    open = [];
    const proposed = await as('hradmin', (s) => proposeOvertimeSetting(s, { notUsed: true }));
    open = [waiting];
    await expect(
      as('admin', (s) => approveRequest(s, proposed.approvalRequestId, {})),
    ).rejects.toThrow('errors.company.overtimeOpen');
    expect(await notUsed()).toBe(false);
  });

  it('changes when a second user approves, and is audited', async () => {
    open = [];
    const { pending } = await as('hradmin', (s) => getOvertimeSetting(s));
    expect(pending).toMatchObject({ notUsed: true });
    const request = pending!.approvalRequestId!;
    await expect(as('hradmin', (s) => approveRequest(s, request, {}))).rejects.toThrow();
    expect(await notUsed()).toBe(false);
    await as('admin', (s) => approveRequest(s, request, {}));
    expect(await notUsed()).toBe(true);
    const audited = await db
      .select({ id: auditLog.id })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.action, 'company.setting.update')));
    expect(audited).toHaveLength(1);
  });

  it('is for someone who sets the company up, and nothing else writes the column', async () => {
    await expect(
      as('employee', (s) => proposeOvertimeSetting(s, { notUsed: false })),
    ).rejects.toThrow(AccessDeniedError);
    expect(await as('employee', (s) => getOvertimeSetting(s))).toMatchObject({
      canChange: false,
      pending: null,
      open: [],
    });
    await expect(
      as('admin', (s) =>
        s.tx.update(orgs).set({ overtimeNotUsed: false }).where(eq(orgs.id, t.orgId)),
      ),
    ).rejects.toThrow();
    expect(await notUsed()).toBe(true);
  });
});
