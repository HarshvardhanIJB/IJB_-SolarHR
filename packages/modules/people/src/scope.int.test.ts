import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import { auditLog, employmentDetails } from '@solarhr/db';
import { AccessDeniedError, NotFoundError, withScope, type Actor } from '@solarhr/core';
import { databaseTestGate } from '@solarhr/core/testing';
import {
  careerTimeline,
  listBankAccounts,
  listDirectory,
  listIdentifiers,
  personActivity,
  readProfile,
  registerPeopleModule,
  removeListRow,
  saveListRow,
  searchPeople,
  updateDetails,
} from './index';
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

describe.skipIf(!gate.available)('who can see which record (database)', () => {
  let t: SeededTestDatabase;
  let financeManager: Actor;
  const run = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    run(await t.actor(key), work);
  const person = (seat: string) => seatPerson(t, seat);
  // Seats: POS-0001 CEO (DHE) · POS-0002 HR head (hradmin) · POS-0003 HR exec (hrexec) · POS-0004 ENG head
  // (manager) with POS-0005 Sameer (employee) and POS-0007 Lakshmi below · POS-0008 FIN head with
  // POS-0009 Vikram (payroll) · POS-0011 and POS-0012 are DHP.
  const ENG_LINE = ['POS-0005', 'POS-0007'];

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    // The finance head has no login in the seed: give her one as a manager of her own line.
    financeManager = await addStaffUser(t, {
      name: 'Isha Demo-Banerjee',
      role: 'hiring_manager',
      scope: 'department',
      ref: t.id('department:FIN'),
      personId: person('POS-0008'),
    });
  });
  afterAll(() => t?.drop());

  it('HR for everything sees every record in full', async () => {
    const rows = await as('hradmin', (s) => listDirectory(s));
    expect(rows).toHaveLength(10);
    expect(rows.every((row) => row.level === 'full')).toBe(true);
    const profile = await as('hradmin', (s) => readProfile(s, person('POS-0011')));
    expect(profile.level).toBe('full');
  });

  it('HR for one entity sees that entity only', async () => {
    const rows = await as('hrexec', (s) => listDirectory(s));
    // DHE holds eight of the ten people; the two DHP people are not found.
    expect(rows).toHaveLength(8);
    expect(rows.every((row) => row.entity === 'DHE')).toBe(true);
    for (const seat of ['POS-0011', 'POS-0012']) {
      expect(await errorOf(as('hrexec', (s) => readProfile(s, person(seat))))).toBeInstanceOf(
        NotFoundError,
      );
      expect(await errorOf(as('hrexec', (s) => listIdentifiers(s, person(seat))))).toBeInstanceOf(
        NotFoundError,
      );
      expect(
        await errorOf(as('hrexec', (s) => updateDetails(s, person(seat), { gender: 'male' }))),
      ).toBeInstanceOf(NotFoundError);
    }
    // Within the entity they can change a record.
    expect(
      (await as('hrexec', (s) => updateDetails(s, person('POS-0005'), { bloodGroup: 'A+' })))
        .changed,
    ).toEqual(['bloodGroup']);
  });

  it('a reduced row and record carry no employment type, confirmation date or contract end', async () => {
    const id = person('POS-0005');
    const { summary } = await as('hradmin', (s) => readProfile(s, id));
    await t.client.db
      .update(employmentDetails)
      .set({
        employmentType: 'fixed_term',
        confirmationDate: '2026-05-01',
        contractEndDate: '2027-04-30',
      })
      .where(eq(employmentDetails.employmentId, summary.employmentId!));
    const full = (await as('hradmin', (s) => listDirectory(s))).find((r) => r.personId === id)!;
    expect(full).toMatchObject({
      employmentType: 'fixed_term',
      confirmationDate: '2026-05-01',
      contractEndDate: '2027-04-30',
    });

    const row = (await as('manager', (s) => listDirectory(s))).find((r) => r.personId === id)!;
    const record = (await as('manager', (s) => readProfile(s, id))).summary;
    for (const field of ['employmentType', 'confirmationDate', 'contractEndDate'] as const) {
      expect(row[field], `${field} in the list`).toBeNull();
      expect(record[field], `${field} on the record`).toBeNull();
    }
    // The joining date stays: the directory shows it to every reader.
    expect(row.dateOfJoining).toBe(full.dateOfJoining);
  });

  it('a manager sees their own line with the reduced field set and nothing else', async () => {
    const rows = await as('manager', (s) => listDirectory(s));
    const own = person('POS-0004');
    const line = rows.filter((row) => row.personId !== own);
    expect(line.map((row) => row.positionCode).sort()).toEqual(ENG_LINE);
    expect(line.every((row) => row.level === 'basic')).toBe(true);
    // The reduced rows carry no completeness and no contact data.
    expect(line.every((row) => row.missing === null && row.phone === null)).toBe(true);
    // The manager's own record is complete: an employee reads themselves.
    expect(rows.find((row) => row.personId === own)?.level).toBe('full');

    const reduced = await as('manager', (s) => readProfile(s, person('POS-0005')));
    expect(reduced.level).toBe('basic');
    // Name, title, department, grade, code, work email, manager: and nothing from the full record.
    expect(Object.keys(reduced).sort()).toEqual(['access', 'level', 'summary']);
    expect(JSON.stringify(reduced.summary)).not.toMatch(
      /dateOfBirth|family|nominee|emergency|aadhaar|bank|personalEmail/i,
    );
    expect(reduced.summary.fullName).toBe('Sameer Demo-Patil');
    expect(reduced.summary.phone).toBeNull();
    // Sections beyond the reduced set are not found for the manager.
    expect(
      await errorOf(as('manager', (s) => listIdentifiers(s, person('POS-0005')))),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(as('manager', (s) => listBankAccounts(s, person('POS-0005')))),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(as('manager', (s) => careerTimeline(s, person('POS-0005')))),
    ).toBeInstanceOf(AccessDeniedError);
    expect(
      await errorOf(as('manager', (s) => personActivity(s, person('POS-0005')))),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(
        as('manager', (s) =>
          saveListRow(s, person('POS-0005'), 'family', { relation: 'Mother', fullName: 'Someone' }),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);
    // Other lines are invisible.
    for (const seat of ['POS-0002', 'POS-0008', 'POS-0009', 'POS-0011']) {
      expect(await errorOf(as('manager', (s) => readProfile(s, person(seat))))).toBeInstanceOf(
        NotFoundError,
      );
    }
  });

  it("another department's manager sees nothing of this line", async () => {
    const rows = await run(financeManager, (s) => listDirectory(s));
    // The finance head sees her own record (as an employee) and her one report in the reduced set.
    expect(rows.map((row) => row.positionCode).sort()).toEqual(['POS-0008', 'POS-0009']);
    for (const seat of ENG_LINE) {
      expect(
        await errorOf(run(financeManager, (s) => readProfile(s, person(seat)))),
      ).toBeInstanceOf(NotFoundError);
    }
    expect(await run(financeManager, (s) => searchPeople(s, 'Sameer'))).toEqual([]);
    expect(await run(financeManager, (s) => searchPeople(s, 'Lakshmi'))).toEqual([]);
    // And the engineering head cannot see the finance line either.
    expect(await errorOf(as('manager', (s) => readProfile(s, person('POS-0009'))))).toBeInstanceOf(
      NotFoundError,
    );
  });

  it('an employee reads only their own record, and cannot change it here', async () => {
    const own = person('POS-0005');
    const profile = await as('employee', (s) => readProfile(s, own));
    expect(profile.level).toBe('full');
    expect(profile.level === 'full' && profile.access.self).toBe(true);
    // Their own phone number is not masked for them.
    expect(profile.summary.phone).toBe('+919000010005');
    const rows = await as('employee', (s) => listDirectory(s));
    expect(rows.map((row) => row.personId)).toEqual([own]);
    // Own identifiers are visible, masked (an employee holds no reveal permission).
    expect(
      (await as('employee', (s) => listIdentifiers(s, own))).kinds.pan.current?.masked,
    ).toMatch(/^XXXXXX/);
    // No other record.
    for (const seat of ['POS-0004', 'POS-0007', 'POS-0002', 'POS-0011']) {
      expect(await errorOf(as('employee', (s) => readProfile(s, person(seat))))).toBeInstanceOf(
        NotFoundError,
      );
    }
    // Read-only here: edits need the manage permission.
    expect(
      await errorOf(as('employee', (s) => updateDetails(s, own, { gender: 'male' }))),
    ).toBeInstanceOf(AccessDeniedError);
    expect(await errorOf(as('employee', (s) => personActivity(s, own)))).toBeInstanceOf(
      AccessDeniedError,
    );
  });

  it('a transfer moves the record into the new entity scope at once', async () => {
    // Move Lakshmi's seat to DHP: the DHE executive loses her, DHP gets her. (Position data is
    // changed directly; WP-10 does it through an approved change.)
    const seat = person('POS-0007');
    expect(await as('hrexec', (s) => readProfile(s, seat))).toMatchObject({ level: 'full' });
    await t.client.pool.query(
      `update position_versions set legal_entity_id = $1 where position_id = (select position_id from employments where person_id = $2)`,
      [t.id('entity:DHP'), seat],
    );
    expect(await errorOf(as('hrexec', (s) => readProfile(s, seat)))).toBeInstanceOf(NotFoundError);
    await t.client.pool.query(
      `update position_versions set legal_entity_id = $1 where position_id = (select position_id from employments where person_id = $2)`,
      [t.id('entity:DHE'), seat],
    );
  });

  it('audits profile edits by section and fields, never by value', async () => {
    const target = person('POS-0003');
    await as('hradmin', (s) =>
      updateDetails(s, target, { personalEmail: 'rohan.private@example.test', gender: 'male' }),
    );
    const family = await as('hradmin', (s) =>
      saveListRow(s, target, 'family', {
        relation: 'Sister',
        fullName: 'Meena Demo-Iyer',
        dateOfBirth: '1995-05-05',
      }),
    );
    await as('hradmin', (s) => removeListRow(s, target, 'family', family.id));
    const rows = await t.client.db.select().from(auditLog).where(eq(auditLog.entityId, target));
    const actions = rows.map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'people.details.update',
        'people.family.add',
        'people.family.remove',
      ]),
    );
    const text = JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
    expect(text).not.toContain('rohan.private@example.test');
    expect(text).not.toContain('Meena');
    const detail = rows.find((row) => row.action === 'people.details.update');
    expect(detail?.metadata).toMatchObject({ fields: ['personalEmail'] });
  });
});
