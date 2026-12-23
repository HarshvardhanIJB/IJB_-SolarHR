import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  employments,
  legalEntities,
  locations,
  people,
  positionDescriptions,
  positions,
  positionVersions,
  positionChangeRequests,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  ConflictError,
  getSubjectResolver,
  NotFoundError,
  usersResource,
  withScope,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  continuousServiceStarts,
  createPerson,
  currentHolder,
  endEmployment,
  getJobDescription,
  getPositionAsOf,
  managerOf,
  moveSeat,
  positionHistory,
  positionIdsByCode,
  positionsAsOf,
  proposeChange,
  registerOrgModule,
  reportsOf,
  resolveDepartmentHead,
  resolveReportingManager,
  saveJobDescription,
  startEmployment,
  vacancies,
  confirmReportingLine,
} from './index';

registerOrgModule();
const gate = await databaseTestGate();
const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

describe.skipIf(!gate.available)('organisation structure (database)', () => {
  let t: SeededTestDatabase;
  const as = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await t.actor(key), work);
  const seat = async (code: string) =>
    (await as('hradmin', (s) => positionIdsByCode(s, [code]))).get(code)!;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
  });
  afterAll(() => t?.drop());

  it('keeps position, person and employment as three separate records', async () => {
    const versionColumns = Object.keys(positionVersions);
    expect(versionColumns).not.toContain('vacant');
    expect(versionColumns).not.toContain('filled');
    expect(versionColumns).not.toContain('holderId');
    expect(Object.keys(positions)).not.toContain('personId');
    expect(Object.keys(people)).not.toContain('positionId');
    const db = t.client.db;
    const [pos] = await db.select({ n: sql<number>`count(*)::int` }).from(positions);
    const [ppl] = await db.select({ n: sql<number>`count(*)::int` }).from(people);
    const [emp] = await db.select({ n: sql<number>`count(*)::int` }).from(employments);
    expect(pos!.n).toBe(15);
    expect(ppl!.n).toBe(10);
    expect(emp!.n).toBe(10); // five seats are not held: three vacant, one frozen, one planned
    // A person can exist with no seat, and a seat with no person.
    await as('hradmin', (s) => createPerson(s, { fullName: 'Pia Demo-Lone' }));
    const [lone] = await db.select({ n: sql<number>`count(*)::int` }).from(people);
    expect(lone!.n).toBe(11);
  });

  it('derives vacancy: active seats nobody holds; frozen and planned seats are not vacancies', async () => {
    const vacant = await as('hradmin', (s) => vacancies(s, { asOf: '2025-01-01' }));
    expect(vacant.map((v) => v.code).sort()).toEqual(['POS-0006', 'POS-0010', 'POS-0013']);
    const all = await as('hradmin', (s) => positionsAsOf(s, { asOf: '2025-01-01' }));
    expect(all.find((p) => p.code === 'POS-0014')).toMatchObject({
      status: 'frozen',
      vacant: false,
      filled: false,
    });
    expect(all.find((p) => p.code === 'POS-0015')).toMatchObject({
      status: 'planned',
      vacant: false,
    });
    expect(all.find((p) => p.code === 'POS-0004')).toMatchObject({ vacant: false, filled: true });
  });

  it('answers "as of" for holders: ending and starting employments keeps history', async () => {
    const hr = await seat('POS-0003');
    const person = await as('hradmin', (s) =>
      createPerson(s, { fullName: 'Reena Demo-Successor', phone: '9000000777' }),
    );
    const current = await as('hradmin', (s) => currentHolder(s, hr, '2025-03-01'));
    expect(current?.fullName).toBe('Rohan Demo-Iyer');
    const [emp] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.positionId, hr));
    await as('hradmin', (s) =>
      endEmployment(s, emp!.id, { endDate: '2025-06-30', reason: 'resigned' }),
    );
    // Vacant after the last day, until the successor starts.
    expect(await as('hradmin', (s) => currentHolder(s, hr, '2025-07-15'))).toBeNull();
    expect(
      (await as('hradmin', (s) => vacancies(s, { asOf: '2025-07-15' }))).map((v) => v.code),
    ).toContain('POS-0003');
    await as('hradmin', (s) =>
      startEmployment(s, { personId: person.id, positionId: hr, startDate: '2025-08-01' }),
    );
    expect((await as('hradmin', (s) => currentHolder(s, hr, '2025-08-02')))?.fullName).toBe(
      'Reena Demo-Successor',
    );
    // Earlier dates still show the earlier holder.
    expect((await as('hradmin', (s) => currentHolder(s, hr, '2025-06-30')))?.fullName).toBe(
      'Rohan Demo-Iyer',
    );
    const history = await as('hradmin', (s) => positionHistory(s, hr));
    expect(history.holders.map((h) => h.fullName)).toEqual([
      'Rohan Demo-Iyer',
      'Reena Demo-Successor',
    ]);
    // A seat is held by one person at a time.
    const other = await as('hradmin', (s) => createPerson(s, { fullName: 'Omar Demo-Overlap' }));
    const clash = await errorOf(
      as('hradmin', (s) =>
        startEmployment(s, { personId: other.id, positionId: hr, startDate: '2025-09-01' }),
      ),
    );
    expect(clash).toBeInstanceOf(ConflictError);
  });

  it('masks phone numbers for viewers without the contact permission and never logs them', async () => {
    const hr = await seat('POS-0003');
    const full = await as('hradmin', (s) => getPositionAsOf(s, hr, '2025-09-01'));
    expect(full.holder?.phone).toBe('+919000000777');
    expect(full.holder?.phoneMasked).toBe(false);
    const masked = await as('director', (s) => getPositionAsOf(s, hr, '2025-09-01'));
    expect(masked.holder?.phone).not.toContain('9000000777');
    expect(masked.holder?.phoneMasked).toBe(true);
    const rows = await t.client.db.select().from(auditLog);
    expect(
      JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    ).not.toContain('9000000777');
  });

  it('applies department scope: a department-scoped user sees and changes only their positions', async () => {
    const visible = await as('manager', (s) => positionsAsOf(s, { asOf: '2025-01-01' }));
    expect(visible.map((p) => p.code).sort()).toEqual([
      'POS-0004',
      'POS-0005',
      'POS-0006',
      'POS-0007',
    ]);
    const hrSeat = await seat('POS-0002');
    expect(
      await errorOf(as('manager', (s) => getPositionAsOf(s, hrSeat, '2025-01-01'))),
    ).toBeInstanceOf(NotFoundError);
    expect(
      await errorOf(as('manager', (s) => reportsOf(s, hrSeat, { asOf: '2025-01-01' }))),
    ).toBeInstanceOf(NotFoundError);
    expect(await errorOf(as('manager', (s) => positionHistory(s, hrSeat)))).toBeInstanceOf(
      NotFoundError,
    );
    // Changes: not another department's seat, and not moving an own seat out of scope.
    const before = await t.client.db.select().from(positionChangeRequests);
    const outside = await errorOf(
      as('manager', (s) =>
        proposeChange(s, {
          kind: 'update',
          positionId: hrSeat,
          effectiveFrom: '2025-02-01',
          values: { title: 'Renamed by manager' },
        }),
      ),
    );
    expect(outside).toBeInstanceOf(NotFoundError);
    const ownSeat = await seat('POS-0007');
    const moveOut = await errorOf(
      as('manager', (s) =>
        proposeChange(s, {
          kind: 'move',
          positionId: ownSeat,
          effectiveFrom: '2025-02-01',
          values: { departmentId: t.id('department:HR') },
        }),
      ),
    );
    expect(moveOut).toBeInstanceOf(AccessDeniedError);
    expect(await t.client.db.select().from(positionChangeRequests)).toHaveLength(before.length);
    // An entity-scoped user (DHE) does not see DHP seats.
    const dhe = await as('hrexec', (s) => positionsAsOf(s, { asOf: '2025-01-01' }));
    expect(dhe.every((p) => p.legalEntityId === t.id('entity:DHE'))).toBe(true);
    expect(dhe.some((p) => p.code === 'POS-0011')).toBe(false);
    // A user without the permission is refused outright.
    expect(
      await errorOf(as('interviewer', (s) => positionsAsOf(s, { asOf: '2025-01-01' }))),
    ).toBeInstanceOf(AccessDeniedError);
  });

  it('resolves the team scope from reporting lines and applies it to user reads', async () => {
    const actor = await t.actor('manager');
    const team = await getSubjectResolver().team({ db: t.client.db, actor });
    expect(team).toEqual(expect.arrayContaining([t.userId('employee'), t.userId('interviewer')]));
    expect(team).not.toContain(t.userId('manager'));
    expect(team).not.toContain(t.userId('hrexec'));
    const visible = await withScope(t.client.db, actor, (s) => s.list(usersResource));
    const ids = visible.map((u) => u.id);
    expect(ids).toEqual(
      expect.arrayContaining([t.userId('manager'), t.userId('employee'), t.userId('interviewer')]),
    );
    expect(ids).not.toContain(t.userId('hrexec'));
    expect(ids).not.toContain(t.userId('payroll'));
  });

  it('puts structure changes through approval: audited, and the maker cannot approve', async () => {
    const ownSeat = await seat('POS-0007');
    const { request, approvalRequestId } = await as('manager', (s) =>
      proposeChange(s, {
        kind: 'update',
        positionId: ownSeat,
        effectiveFrom: '2025-06-01',
        reason: 'Re-titled',
        values: { title: 'Design Engineer (Solar)' },
      }),
    );
    expect(request.status).toBe('pending');
    // Nothing changes until approved.
    expect((await as('hradmin', (s) => getPositionAsOf(s, ownSeat, '2025-06-02'))).title).toBe(
      'Design Engineer',
    );
    // The maker cannot approve their own change.
    expect(
      await errorOf(as('manager', (s) => approveRequest(s, approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    // A second person (HR) approves.
    await as('hradmin', (s) => approveRequest(s, approvalRequestId));
    expect((await as('hradmin', (s) => getPositionAsOf(s, ownSeat, '2025-06-02'))).title).toBe(
      'Design Engineer (Solar)',
    );
    // As-of reads keep the earlier version.
    expect((await as('hradmin', (s) => getPositionAsOf(s, ownSeat, '2025-05-31'))).title).toBe(
      'Design Engineer',
    );
    const actions = (await t.client.db.select().from(auditLog))
      .filter((row) => row.entityId === request.id || row.entityId === ownSeat)
      .map((row) => row.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'org.position.change.propose',
        'approval.submit',
        'approval.approve',
        'org.position.change.apply',
      ]),
    );
    const [applied] = (await t.client.db.select().from(auditLog)).filter(
      (row) => row.action === 'org.position.change.apply' && row.entityId === ownSeat,
    );
    expect(applied!.metadata).toMatchObject({
      proposedBy: t.userId('manager'),
      approvedBy: t.userId('hradmin'),
    });
    const history = await as('hradmin', (s) => positionHistory(s, ownSeat));
    expect(history.versions.map((v) => v.title)).toEqual([
      'Design Engineer',
      'Design Engineer (Solar)',
    ]);
    expect(history.versions[0]!.effectiveTo).toBe('2025-05-31');
    // A change dated before a version that already exists is refused up front.
    const backdated = await errorOf(
      as('hradmin', (s) =>
        proposeChange(s, {
          kind: 'update',
          positionId: ownSeat,
          effectiveFrom: '2025-01-01',
          values: { title: 'Too early' },
        }),
      ),
    );
    expect(backdated).toMatchObject({ code: 'errors.org.laterChangeScheduled' });
  });

  it('creates, freezes and closes seats through requests, and refuses loops and held seats', async () => {
    const head = await seat('POS-0004');
    const created = await as('hradmin', (s) =>
      proposeChange(s, {
        kind: 'create',
        effectiveFrom: '2025-07-01',
        values: {
          title: 'Planning Engineer',
          departmentId: t.id('department:ENG'),
          gradeId: t.id('grade:L5'),
          legalEntityId: t.id('entity:DHE'),
          reportsToPositionId: head,
        },
      }),
    );
    // hradmin is the only hr_admin and the maker: the step falls to the fallback role (admin).
    expect(
      await errorOf(as('hradmin', (s) => approveRequest(s, created.approvalRequestId))),
    ).toBeInstanceOf(AccessDeniedError);
    await as('admin', (s) => approveRequest(s, created.approvalRequestId));
    const [row] = await t.client.db
      .select()
      .from(positionChangeRequests)
      .where(eq(positionChangeRequests.id, created.request.id));
    expect(row!.status).toBe('approved');
    const newSeat = row!.positionId!;
    const [version] = await t.client.db
      .select()
      .from(positionVersions)
      .where(eq(positionVersions.positionId, newSeat));
    expect(version).toMatchObject({ title: 'Planning Engineer', status: 'active' });
    expect(
      (await as('hradmin', (s) => vacancies(s, { asOf: '2025-07-02' }))).map((v) => v.positionId),
    ).toContain(newSeat);
    // A loop is refused.
    const loop = await errorOf(
      as('hradmin', (s) =>
        proposeChange(s, {
          kind: 'reporting_line',
          positionId: head,
          effectiveFrom: '2025-08-01',
          values: { reportsToPositionId: newSeat },
        }),
      ),
    );
    expect(loop).toMatchObject({ code: 'errors.org.reportsToLoop' });
    // A held seat cannot be closed; a seat with reports cannot be closed.
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeChange(s, { kind: 'close', positionId: head, effectiveFrom: '2025-08-01' }),
        ),
      ),
    ).toMatchObject({ code: 'errors.org.closeHeld' });
    // Freeze the new vacant seat, then close it.
    const freeze = await as('hradmin', (s) =>
      proposeChange(s, { kind: 'freeze', positionId: newSeat, effectiveFrom: '2025-08-01' }),
    );
    await as('admin', (s) => approveRequest(s, freeze.approvalRequestId));
    expect((await as('hradmin', (s) => getPositionAsOf(s, newSeat, '2025-08-02'))).status).toBe(
      'frozen',
    );
    expect(
      (await as('hradmin', (s) => vacancies(s, { asOf: '2025-08-02' }))).some(
        (v) => v.positionId === newSeat,
      ),
    ).toBe(false);
    // One open request per seat.
    const open = await as('hradmin', (s) =>
      proposeChange(s, { kind: 'close', positionId: newSeat, effectiveFrom: '2025-09-01' }),
    );
    expect(
      await errorOf(
        as('hradmin', (s) =>
          proposeChange(s, { kind: 'unfreeze', positionId: newSeat, effectiveFrom: '2025-09-01' }),
        ),
      ),
    ).toBeInstanceOf(ConflictError);
    await as('admin', (s) => approveRequest(s, open.approvalRequestId));
    expect((await as('hradmin', (s) => getPositionAsOf(s, newSeat, '2025-09-02'))).status).toBe(
      'closed',
    );
  });

  it('walks the reporting line: manager of, with a vacant manager passed over, and reports of', async () => {
    const six = await seat('POS-0006'); // vacant; reports to POS-0005 (Sameer)
    const five = await seat('POS-0005');
    const four = await seat('POS-0004');
    const m = await as('hradmin', (s) => managerOf(s, six, '2025-01-01'));
    expect(m.manager?.code).toBe('POS-0005');
    expect(m.skippedVacant).toHaveLength(0);
    // Reports of POS-0004: direct and deep.
    const direct = await as('hradmin', (s) => reportsOf(s, four, { asOf: '2025-01-01' }));
    expect(direct.map((p) => p.code)).toEqual(['POS-0005', 'POS-0007']);
    const deep = await as('hradmin', (s) => reportsOf(s, four, { asOf: '2025-01-01', deep: true }));
    expect(deep.map((p) => p.code).sort()).toEqual(['POS-0005', 'POS-0006', 'POS-0007']);
    // End the head's employment: POS-0005's manager seat is vacant, the next filled seat up is the CEO.
    const [emp] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.positionId, four));
    await as('hradmin', (s) => endEmployment(s, emp!.id, { endDate: '2025-10-31' }));
    const up = await as('hradmin', (s) => managerOf(s, five, '2025-11-15'));
    expect(up.manager?.code).toBe('POS-0001');
    expect(up.skippedVacant.map((p) => p.code)).toEqual(['POS-0004']);
    // Reinstate for the tests that follow.
    const person = await as('hradmin', (s) => createPerson(s, { fullName: 'Ravi Demo-Acting' }));
    await as('hradmin', (s) =>
      startEmployment(s, { personId: person.id, positionId: four, startDate: '2025-11-01' }),
    );
  });

  it('resolves reporting_manager and department_head from the tables, passing a vacant manager', async () => {
    // Sameer (employee, POS-0005) reports to POS-0004, whose holder now has no login (acting person):
    // the next seat with someone who can act is the CEO (director).
    const request = {
      makerId: t.userId('employee'),
      submittedBy: null,
      departmentId: t.id('department:ENG'),
    } as never;
    const resolve = (fn: typeof resolveReportingManager, onDate: string) =>
      as('admin', (s) => fn({ session: s, request, facts: {}, ref: '', onDate }));
    expect(await resolve(resolveReportingManager, '2025-11-15')).toEqual([t.userId('director')]);
    expect(await resolve(resolveDepartmentHead, '2025-11-15')).toEqual([t.userId('director')]);
    // Earlier, while Farhan held the seat, he is both.
    expect(await resolve(resolveReportingManager, '2025-05-01')).toEqual([t.userId('manager')]);
    expect(await resolve(resolveDepartmentHead, '2025-05-01')).toEqual([t.userId('manager')]);
    // The head's own request goes to the head's manager, never to the head.
    const head = {
      makerId: t.userId('manager'),
      submittedBy: null,
      departmentId: t.id('department:ENG'),
    } as never;
    expect(
      await as('admin', (s) =>
        resolveDepartmentHead({
          session: s,
          request: head,
          facts: {},
          ref: '',
          onDate: '2025-05-01',
        }),
      ),
    ).toEqual([t.userId('director')]);
    // A person with no seat has no reporting manager.
    const nobody = { makerId: t.userId('admin'), submittedBy: null, departmentId: null } as never;
    expect(
      await as('admin', (s) =>
        resolveReportingManager({
          session: s,
          request: nobody,
          facts: {},
          ref: '',
          onDate: '2025-05-01',
        }),
      ),
    ).toEqual([]);
  });

  it('confirms an inferred reporting line', async () => {
    const quality = await seat('POS-0013');
    expect(
      (await as('hradmin', (s) => getPositionAsOf(s, quality, '2025-01-01'))).reportsToInferred,
    ).toBe(true);
    await as('hradmin', (s) => confirmReportingLine(s, quality));
    expect(
      (await as('hradmin', (s) => getPositionAsOf(s, quality, '2025-01-01'))).reportsToInferred,
    ).toBe(false);
    const log = (await t.client.db.select().from(auditLog)).filter(
      (r) => r.action === 'org.position.reporting_line.confirm',
    );
    expect(log).toHaveLength(1);
  });

  it('keeps job descriptions as append-only versions', async () => {
    const five = await seat('POS-0005');
    const before = await as('hradmin', (s) => getJobDescription(s, five));
    expect(before.current?.version).toBe(1);
    const saved = await as('hradmin', (s) =>
      saveJobDescription(s, five, {
        summary: 'Leads design reviews.',
        responsibilities: ['Review layouts', 'Mentor juniors'],
        effectiveFrom: '2025-04-01',
      }),
    );
    expect(saved.version).toBe(2);
    const after = await as('hradmin', (s) => getJobDescription(s, five));
    expect(after.history.map((v) => v.version)).toEqual([2, 1]);
    expect(after.current?.responsibilities).toEqual(['Review layouts', 'Mentor juniors']);
    await expect(
      t.client.db
        .update(positionDescriptions)
        .set({ summary: 'rewritten' })
        .where(eq(positionDescriptions.id, saved.id)),
    ).rejects.toThrow();
    // A user outside the seat's scope cannot read or write it.
    const hrSeat = await seat('POS-0002');
    expect(await errorOf(as('manager', (s) => getJobDescription(s, hrSeat)))).toBeInstanceOf(
      NotFoundError,
    );
    expect(
      await errorOf(
        as('manager', (s) => saveJobDescription(s, hrSeat, { summary: 'x', responsibilities: [] })),
      ),
    ).toBeInstanceOf(NotFoundError);
  });

  it('refuses overlapping versions at the database', async () => {
    const five = await seat('POS-0005');
    const [v] = await t.client.db
      .select()
      .from(positionVersions)
      .where(eq(positionVersions.positionId, five));
    await expect(
      t.client.db.insert(positionVersions).values({
        ...v!,
        id: undefined as never,
        effectiveFrom: '2024-12-01',
        effectiveTo: '2024-12-31',
      }),
    ).rejects.toThrow();
  });

  it('moves an employment to another seat, keeping its id and the history of both seats', async () => {
    const admin = await t.actor('admin');
    const employmentId = t.id('employment:POS-0007');
    const move = (onDate: string, toPositionId: string) =>
      withScope(t.client.db, admin, (s) =>
        moveSeat(s, { employmentId, toPositionId, onDate, reason: 'Team change' }),
      );
    // Another employer and a held seat are refused.
    await expect(move('2026-03-01', t.id('position:POS-0013'))).rejects.toMatchObject({
      code: 'errors.org.otherEmployer',
    });
    await expect(move('2026-03-01', t.id('position:POS-0005'))).rejects.toMatchObject({
      code: 'errors.org.seatHeld',
    });
    const [before] = await t.client.db
      .select()
      .from(employments)
      .where(eq(employments.id, employmentId));
    // The seat moved to must be on an entity that is open on the day: closed on 28 February, a move
    // on 1 March is refused (a move on the last day itself would not be).
    const [target] = await t.client.db
      .select({ entityId: positionVersions.legalEntityId })
      .from(positionVersions)
      .where(eq(positionVersions.positionId, t.id('position:POS-0006')));
    await t.client.db
      .update(legalEntities)
      .set({ closedOn: '2026-02-28' })
      .where(eq(legalEntities.id, target!.entityId!));
    await expect(move('2026-03-01', t.id('position:POS-0006'))).rejects.toMatchObject({
      code: 'errors.org.entityClosed',
    });
    await t.client.db
      .update(legalEntities)
      .set({ closedOn: null })
      .where(eq(legalEntities.id, target!.entityId!));
    const moved = await move('2026-03-01', t.id('position:POS-0006'));
    expect(moved.employment).toMatchObject({ id: employmentId, startDate: '2026-03-01' });
    expect(moved.previous).toMatchObject({
      positionId: before!.positionId,
      startDate: before!.startDate,
      endDate: '2026-02-28',
      continuedByEmploymentId: employmentId,
    });
    expect(
      (await continuousServiceStarts(t.client.db, t.orgId, [employmentId])).get(employmentId),
    ).toBe(before!.startDate);
    // The earlier period cannot be ended or moved again as if it were an employment.
    await expect(
      withScope(t.client.db, admin, (s) =>
        endEmployment(s, moved.previous.id, { endDate: '2026-02-01' }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('refuses, in words, a seat or an employment on an entity or location closed before the date', async () => {
    const db = t.client.db;
    const entity = t.id('entity:DHP');
    const place = t.id('location:PUN-HO');
    await db
      .update(legalEntities)
      .set({ closedOn: '2025-01-31' })
      .where(eq(legalEntities.id, entity));
    await db.update(locations).set({ closedOn: '2025-01-31' }).where(eq(locations.id, place));
    try {
      // A new seat on a closed entity or place, from a date after its last day, is refused.
      const newSeat = (extra: { legalEntityId?: string; locationId?: string }) =>
        as('hradmin', (s) =>
          proposeChange(s, {
            kind: 'create',
            effectiveFrom: '2025-06-01',
            values: {
              title: 'Seat on a closed place',
              departmentId: t.id('department:ENG'),
              gradeId: t.id('grade:L5'),
              ...extra,
            },
          }),
        );
      expect(await errorOf(newSeat({ legalEntityId: entity }))).toMatchObject({
        code: 'errors.org.entityClosed',
      });
      expect(await errorOf(newSeat({ locationId: place }))).toMatchObject({
        code: 'errors.org.locationClosed',
      });
      // A new employment on a seat whose entity or place is closed before the start is refused.
      const vacant = (await as('hradmin', (s) => vacancies(s, { asOf: '2026-06-01' })))[0]!;
      const seatEntity = (
        await t.client.db
          .select({ entityId: positionVersions.legalEntityId })
          .from(positionVersions)
          .where(eq(positionVersions.positionId, vacant.positionId))
      )[0]!.entityId!;
      await db
        .update(legalEntities)
        .set({ closedOn: '2025-12-31' })
        .where(eq(legalEntities.id, seatEntity));
      const newcomer = await as('hradmin', (s) => createPerson(s, { fullName: 'Nita Demo-Late' }));
      expect(
        await errorOf(
          as('hradmin', (s) =>
            startEmployment(s, {
              personId: newcomer.id,
              positionId: vacant.positionId,
              startDate: '2026-06-01',
            }),
          ),
        ),
      ).toMatchObject({ code: 'errors.org.entityClosed' });
      await db
        .update(legalEntities)
        .set({ closedOn: null })
        .where(eq(legalEntities.id, seatEntity));
    } finally {
      await db.update(legalEntities).set({ closedOn: null }).where(eq(legalEntities.id, entity));
      await db.update(locations).set({ closedOn: null }).where(eq(locations.id, place));
    }
  });
});
