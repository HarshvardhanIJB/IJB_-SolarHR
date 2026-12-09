import { eq } from '@solarhr/db/orm';
import {
  auditLog,
  notifications,
  personAddresses,
  personChangeRequests,
  personDetails,
  rolePermissions,
} from '@solarhr/db';
import {
  approveRequest,
  NotFoundError,
  rejectRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  celebrations,
  getChangeRequest,
  listProfileChangeRequests,
  myChangeRequests,
  readProfile,
  requestMyChange,
  revealBankAccount,
  setMyBirthdayPreference,
  withdrawMyChange,
} from './index';
import { seedPeopleRequests } from './seed';
import { createSeededTestDatabase, type SeededTestDatabase } from './testing';

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('profile change requests and celebrations (database)', () => {
  let t: SeededTestDatabase;
  let hrAdmin: Actor;
  let employee: Actor; // Sameer Demo-Patil
  let personId: string;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeopleRequests(t.client.db, t.orgId);
    hrAdmin = await t.actor('hradmin');
    employee = await t.actor('employee');
    personId = t.id('person:POS-0005');
  });

  afterAll(async () => {
    await t?.drop();
  });

  const newAddress = {
    kind: 'current',
    line1: '14 Demo Residency',
    line2: null,
    city: 'Pune',
    stateCode: 'MH',
    pincode: '411045',
  };

  it('applies an approved address as a new effective-dated row and tells the person', async () => {
    const rowsBefore = await t.client.db
      .select()
      .from(personAddresses)
      .where(eq(personAddresses.personId, personId));
    const request = await as(employee, (s) =>
      requestMyChange(s, { section: 'address', values: newAddress, note: 'Moved house' }),
    );
    // Nothing changes until HR decides, and the person cannot decide it themselves.
    expect(
      await t.client.db
        .select()
        .from(personAddresses)
        .where(eq(personAddresses.personId, personId)),
    ).toHaveLength(rowsBefore.length);
    await expect(
      as(employee, (s) => approveRequest(s, request.approvalRequestId)),
    ).rejects.toThrow();
    const view = await as(hrAdmin, (s) => getChangeRequest(s, request.id));
    expect(view.before).toMatchObject({ kind: 'current' });
    expect(view.after).toMatchObject({ line1: '14 Demo Residency' });
    expect(view.can.decide).toBe(true);
    await as(hrAdmin, (s) => approveRequest(s, request.approvalRequestId));

    const rows = await t.client.db
      .select()
      .from(personAddresses)
      .where(eq(personAddresses.personId, personId));
    expect(rows).toHaveLength(rowsBefore.length + 1);
    const current = rows.find((r) => r.kind === 'current' && r.effectiveTo === null)!;
    expect(current.line1).toBe('14 Demo Residency');
    expect(rows.filter((r) => r.kind === 'current' && r.effectiveTo !== null)).toHaveLength(1);
    expect((await as(employee, (s) => myChangeRequests(s)))[0]).toMatchObject({
      status: 'approved',
    });
    const told = await t.client.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, employee.userId!));
    expect(told.map((n) => n.eventKey)).toContain('people.change.decided');
    const audit = await t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'people.address.set'));
    expect(audit.at(-1)!.actorUserId).toBe(hrAdmin.userId);
  });

  it('keeps a rejected change off the record, with the reason', async () => {
    const request = await as(employee, (s) =>
      requestMyChange(s, { section: 'details', values: { bloodGroup: 'AB-' } }),
    );
    await as(hrAdmin, (s) =>
      rejectRequest(s, request.approvalRequestId, { comment: 'Attach the blood group card' }),
    );
    const [details] = await t.client.db
      .select()
      .from(personDetails)
      .where(eq(personDetails.personId, personId));
    expect(details!.bloodGroup).not.toBe('AB-');
    expect((await as(employee, (s) => getChangeRequest(s, request.id))).decisionComment).toBe(
      'Attach the blood group card',
    );
  });

  it('replaces a family member with a new row instead of rewriting the old one', async () => {
    const add = await as(employee, (s) =>
      requestMyChange(s, {
        section: 'emergency',
        values: { fullName: 'Meera Demo-Patil', relation: 'Sister', phone: '9000012345' },
      }),
    );
    await as(hrAdmin, (s) => approveRequest(s, add.approvalRequestId));
    const profile = await as(employee, (s) => readProfile(s, personId));
    if (profile.level !== 'full') throw new Error('expected the full record');
    const meera = profile.emergencyContacts.find((c) => c.fullName === 'Meera Demo-Patil')!;
    const edit = await as(employee, (s) =>
      requestMyChange(s, {
        section: 'emergency',
        values: {
          id: meera.id,
          fullName: 'Meera Demo-Patil',
          relation: 'Sister',
          phone: '9000054321',
        },
      }),
    );
    await as(hrAdmin, (s) => approveRequest(s, edit.approvalRequestId));
    const after = await as(employee, (s) => readProfile(s, personId));
    if (after.level !== 'full') throw new Error('expected the full record');
    const current = after.emergencyContacts.filter((c) => c.fullName === 'Meera Demo-Patil');
    expect(current).toHaveLength(1);
    expect(current[0]!.id).not.toBe(meera.id);
    expect(current[0]!.phone).toBe('+919000054321');
  });

  it('keeps a bank number sealed and masked, and logs a reveal', async () => {
    const request = await as(employee, (s) =>
      requestMyChange(s, {
        section: 'bank',
        values: {
          accountHolderName: 'Sameer Demo-Patil',
          bankName: 'Demo Bank',
          ifsc: 'DEMO0004321',
          accountNumber: '000555987654',
        },
      }),
    );
    const [row] = await t.client.db
      .select()
      .from(personChangeRequests)
      .where(eq(personChangeRequests.id, request.id));
    expect(JSON.stringify(row)).not.toContain('000555987654');
    expect(JSON.stringify(row!.payload)).toContain('7654');
    const view = await as(hrAdmin, (s) => getChangeRequest(s, request.id));
    expect(JSON.stringify(view)).not.toContain('000555987654');
    const revealed = await as(hrAdmin, (s) =>
      revealBankAccount(s, personId, view.sealedRecordId!, 'Checking the passbook copy'),
    );
    expect(revealed).toBe('000555987654');
    const reveals = await t.client.db.select().from(auditLog).where(eq(auditLog.action, 'reveal'));
    expect(reveals).toHaveLength(1);
    await as(hrAdmin, (s) => approveRequest(s, request.approvalRequestId));
    expect((await as(employee, (s) => getChangeRequest(s, request.id))).status).toBe('approved');
  });

  it('lets a person withdraw, and hides requests from other departments and colleagues', async () => {
    const request = await as(employee, (s) =>
      requestMyChange(s, { section: 'details', values: { nationality: 'Indian (updated)' } }),
    );
    await expect(
      as(await t.actor('interviewer'), (s) => getChangeRequest(s, request.id)),
    ).rejects.toBeInstanceOf(NotFoundError);
    const finance: Actor = {
      ...(await t.actor('manager')),
      grants: [
        {
          permission: 'people.profile.manage',
          scopeType: 'department',
          scopeRef: t.id('department:FIN'),
          departmentIds: [t.id('department:FIN')],
          roleKey: 'test',
        },
      ],
    };
    expect(await as(finance, (s) => listProfileChangeRequests(s))).toEqual([]);
    await expect(as(finance, (s) => getChangeRequest(s, request.id))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await as(employee, (s) => withdrawMyChange(s, request.id));
    expect((await as(employee, (s) => getChangeRequest(s, request.id))).status).toBe('withdrawn');
  });

  it('never returns a birth year, and hides a birthday the person keeps private', async () => {
    const [details] = await t.client.db
      .select()
      .from(personDetails)
      .where(eq(personDetails.personId, personId));
    const [year, month, day] = details!.dateOfBirth!.split('-');
    const asOf = `2027-${month}-${day}`;
    const seen = await as(employee, (s) => celebrations(s, { asOf }));
    const mine = seen.birthdays.find((b) => b.personId === personId)!;
    expect(mine).toMatchObject({ month: Number(month), day: Number(day), inDays: 0 });
    expect(Object.keys(mine).sort()).toEqual(
      ['day', 'department', 'inDays', 'month', 'name', 'personId', 'title'].sort(),
    );
    expect(JSON.stringify(seen)).not.toContain(year!);
    await as(employee, (s) => setMyBirthdayPreference(s, true));
    const after = await as(hrAdmin, (s) => celebrations(s, { asOf }));
    expect(after.birthdays.map((b) => b.personId)).not.toContain(personId);
  });

  it('shows celebrations only within the viewer’s grant', async () => {
    const grants = await t.client.db
      .select()
      .from(rolePermissions)
      .where(eq(rolePermissions.permission, 'people.celebrations.read'));
    expect(grants.length).toBeGreaterThan(0);
    const nobody: Actor = { ...employee, grants: [] };
    await expect(as(nobody, (s) => celebrations(s))).rejects.toThrow();
  });
});
