import { createHash } from 'node:crypto';
import { and, eq, inArray, ne } from '@solarhr/db/orm';
import { documentConsents, personDetails, roleAssignments, roles } from '@solarhr/db';
import {
  approveRequest,
  getRequestDetail,
  rejectRequest,
  sendBackRequest,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AADHAAR_CONSENT_TEXT,
  getChangeRequest,
  readProfile,
  removeListRow,
  requestMyChange,
  resubmitMyChange,
  updateDetails,
  withdrawMyChange,
} from './index';
import { seedPeopleRequests } from './seed';
import { addStaffUser, createSeededTestDatabase, type SeededTestDatabase } from './testing';

/* One test per finding of the code review of record change requests. */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('record changes: review findings (database)', () => {
  let t: SeededTestDatabase;
  let hrAdmin: Actor;
  let employee: Actor;
  let personId: string;

  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(t.client.db, actor, work);
  const approve = (id: string) => as(hrAdmin, (s) => approveRequest(s, id));
  const ask = (values: Record<string, unknown>) =>
    as(employee, (s) => requestMyChange(s, { section: 'details', values }));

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

  it('does not write over what changed after the change was asked', async () => {
    const request = await ask({ bloodGroup: 'AB-' });
    await as(hrAdmin, (s) => updateDetails(s, personId, { bloodGroup: 'O+' }));
    await expect(approve(request.approvalRequestId)).rejects.toMatchObject({
      code: 'errors.people.changedSince',
    });
    const [details] = await t.client.db
      .select()
      .from(personDetails)
      .where(eq(personDetails.personId, personId));
    expect(details!.bloodGroup).toBe('O+');
    const view = await as(hrAdmin, (s) => getChangeRequest(s, request.id));
    expect(view.changedSince).toEqual({ current: { bloodGroup: 'O+' } });

    // It can be sent back; sent again it compares with the record as it now is.
    await as(hrAdmin, (s) =>
      sendBackRequest(s, request.approvalRequestId, { comment: 'Please check it again' }),
    );
    await as(employee, (s) => resubmitMyChange(s, request.id));
    await approve(request.approvalRequestId);
    expect((await as(hrAdmin, (s) => getChangeRequest(s, request.id))).status).toBe('approved');
  });

  it('refuses, and lets HR reject, a change to an entry retired since', async () => {
    const add = await as(employee, (s) =>
      requestMyChange(s, {
        section: 'emergency',
        values: { fullName: 'Nila Demo-Patil', relation: 'Aunt', phone: '9000011111' },
      }),
    );
    await approve(add.approvalRequestId);
    const profile = await as(employee, (s) => readProfile(s, personId));
    if (profile.level !== 'full') throw new Error('expected the full record');
    const nila = profile.emergencyContacts.find((c) => c.fullName === 'Nila Demo-Patil')!;
    const edit = await as(employee, (s) =>
      requestMyChange(s, {
        section: 'emergency',
        values: { id: nila.id, fullName: nila.fullName, relation: 'Aunt', phone: '9000022222' },
      }),
    );
    await as(hrAdmin, (s) => removeListRow(s, personId, 'emergency', nila.id));
    await expect(approve(edit.approvalRequestId)).rejects.toMatchObject({
      code: 'errors.people.changedSince',
    });
    await as(hrAdmin, (s) =>
      rejectRequest(s, edit.approvalRequestId, { comment: 'That entry was removed' }),
    );
    expect((await as(hrAdmin, (s) => getChangeRequest(s, edit.id))).status).toBe('rejected');
  });

  it('lets one request wait per part of the record, even when two are sent at once', async () => {
    const member = (fullName: string) =>
      as(employee, (s) =>
        requestMyChange(s, {
          section: 'family',
          values: { fullName, relation: 'daughter', isDependent: true },
        }),
      );
    await member('Asha Demo-Patil');
    await expect(member('Asha Demo-Patil')).rejects.toMatchObject({
      code: 'errors.people.changePending',
    });
    await expect(member('Ravi Demo-Patil')).resolves.toBeDefined();

    const results = await Promise.allSettled([
      ask({ preferredName: 'Sam' }),
      ask({ preferredName: 'Sammy' }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('frees the part when a request is sent back', async () => {
    const live = (line1: string) =>
      as(employee, (s) =>
        requestMyChange(s, {
          section: 'address',
          values: { kind: 'current', line1, city: 'Pune', stateCode: 'MH', pincode: '411045' },
        }),
      );
    const open = await live('1 First Demo Street');
    await expect(live('2 Second Demo Street')).rejects.toMatchObject({
      code: 'errors.people.changePending',
    });
    await as(hrAdmin, (s) =>
      sendBackRequest(s, open.approvalRequestId, { comment: 'Attach the proof' }),
    );
    const second = await live('2 Second Demo Street');
    await expect(as(employee, (s) => resubmitMyChange(s, open.id))).rejects.toMatchObject({
      code: 'errors.people.changePending',
    });
    expect(second.id).not.toBe(open.id);
  });

  it('lets nobody approve a change to their own record (the person is the maker)', async () => {
    const own = await addStaffUser(t, {
      name: 'Own Demo-Admin',
      role: 'hr_admin',
      scope: 'all',
      personId: t.id('person:POS-0007'),
    });
    const request = await as(own, (s) =>
      requestMyChange(s, { section: 'details', values: { bloodGroup: 'A+' } }),
    );
    await expect(as(own, (s) => approveRequest(s, request.approvalRequestId))).rejects.toThrow();
  });

  it('records the consent in the server’s own words', async () => {
    const own = await addStaffUser(t, {
      name: 'Consent Demo-Person',
      role: 'employee',
      scope: 'all',
      personId: t.id('person:POS-0008'),
    });
    await as(own, (s) =>
      requestMyChange(s, {
        section: 'identifier',
        values: { kind: 'aadhaar', value: '234123412346' },
        consent: true,
      }),
    );
    const [consent] = await t.client.db
      .select()
      .from(documentConsents)
      .where(eq(documentConsents.subjectUserId, t.id('person:POS-0008')));
    expect(consent!.textSha256).toBe(
      createHash('sha256').update(AADHAAR_CONSENT_TEXT).digest('hex'),
    );
  });

  // Last: it leaves the person asking as the only one who could approve.
  it('says when nobody but the person asking could approve, so it can be taken back', async () => {
    const emergency = (fullName: string) =>
      as(employee, (s) =>
        requestMyChange(s, {
          section: 'emergency',
          values: { fullName, relation: 'Uncle', phone: '9000033333' },
        }),
      );
    const view = (id: string) => as(employee, (s) => getChangeRequest(s, id));
    const flagged = (approvalRequestId: string) =>
      as(employee, (s) => getRequestDetail(s, approvalRequestId)).then((d) => d.noOtherApprover);
    const usual = await emergency('Dev Demo-Patil');
    expect(await flagged(usual.approvalRequestId)).toBe(false);

    const approving = await t.client.db
      .select({ id: roles.id, key: roles.key })
      .from(roles)
      .where(inArray(roles.key, ['hr_admin', 'admin']));
    await t.client.db.delete(roleAssignments).where(
      and(
        inArray(
          roleAssignments.roleId,
          approving.map((r) => r.id),
        ),
        ne(roleAssignments.userId, employee.userId!),
      ),
    );
    await t.client.db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: employee.userId!,
      roleId: approving.find((r) => r.key === 'hr_admin')!.id,
      scopeType: 'all',
      effectiveFrom: '2024-04-01',
    });
    const alone = await emergency('Om Demo-Patil');
    expect(await view(alone.id)).toMatchObject({ status: 'pending' });
    expect(await flagged(alone.approvalRequestId)).toBe(true);
    await as(employee, (s) => withdrawMyChange(s, alone.id));
    expect(await view(alone.id)).toMatchObject({ status: 'withdrawn' });
  });
});
