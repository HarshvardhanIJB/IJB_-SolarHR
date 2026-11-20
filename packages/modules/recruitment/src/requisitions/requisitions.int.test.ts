import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AccessDeniedError,
  approveRequest,
  getRequestDetail,
  NotFoundError,
  saveWorkflow,
  sendBackRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  createPerson,
  listChangeRequests,
  positionIdsByCode,
  registerOrgModule,
  startEmployment,
} from '@solarhr/module-org';
import {
  cancelRequisition,
  closeRequisition,
  applyJobDescription,
  createOpening,
  createRequisition,
  getRequisition,
  holdRequisition,
  listRequisitions,
  markRequisitionFilled,
  publishOpening,
  resumeRequisition,
  startRequisitionFromSeat,
  submitRequisition,
  updateOpening,
  updateRequisition,
  getOpening,
  DEMO_DIRECTOR_GRADE_RANK,
  REQUISITION_WORKFLOW_NAME,
} from '../index';
import { createStaffWithRole, seedRecruitmentForTest, type TestStaff } from '../testing';

registerOrgModule();
const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );

const inDays = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!gate.available)('requisitions and openings (database)', () => {
  let t: SeededTestDatabase;
  let hr2: TestStaff;
  let director2: TestStaff;
  let engManager: TestStaff;
  /** The approved requisition for the design seat (made in the "sent back" test). */
  let approvedDesign: string;

  const actorOf = async (who: string | TestStaff): Promise<Actor> =>
    typeof who === 'string' ? t.actor(who) : who.actor();
  const as = async <R>(who: string | TestStaff, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, await actorOf(who), work);
  const seat = async (code: string) =>
    (await as('hradmin', (s) => positionIdsByCode(s, [code]))).get(code)!;

  const draftFor = (positionId: string) => ({
    positionId,
    budgetMinPaise: '60000000',
    budgetMaxPaise: '84000000',
    targetJoinDate: inDays(90),
    justification: 'Needed to keep project designs on schedule this year.',
  });
  const approvalOf = async (who: string | TestStaff, requisitionId: string) => {
    const view = await as(who, (s) => getRequisition(s, requisitionId));
    expect(view.approvalRequestId).not.toBeNull();
    return view.approvalRequestId!;
  };
  const approve = (who: string | TestStaff, approvalId: string) =>
    as(who, (s) => approveRequest(s, approvalId));
  const state = async (who: string | TestStaff, requisitionId: string) =>
    (await as(who, (s) => getRequisition(s, requisitionId))).state;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    hr2 = await createStaffWithRole(t, { name: 'Hema Demo-Second', roleKey: 'hr_admin' });
    director2 = await createStaffWithRole(t, { name: 'Dev Demo-Director', roleKey: 'director' });
    engManager = await createStaffWithRole(t, {
      name: 'Esha Demo-Engineering',
      roleKey: 'hiring_manager',
      scope: { department: 'ENG' },
    });
  });
  afterAll(() => t?.drop());

  it('the maker cannot approve; department head then HR approve a junior grade (no director step)', async () => {
    const design = await seat('POS-0006'); // Design Engineer, grade L6 (rank 6)
    const created = await as('hrexec', (s) => createRequisition(s, draftFor(design)));
    expect(created.state).toBe('draft');
    expect(created.number).toMatch(/^REQ\/DHE\/\d{2}-\d{2}\/\d{4}$/);
    // Grade, department and entity come from the seat, not from the form.
    expect(created.title).toBe('Design Engineer');
    expect(created.departmentId).toBe(t.id('department:ENG'));
    expect(created.gradeId).toBe(t.id('grade:L6'));

    await as('hrexec', (s) => submitRequisition(s, created.id));
    expect(await state('hrexec', created.id)).toBe('submitted');
    const approvalId = await approvalOf('hrexec', created.id);

    // The maker is never assigned and cannot decide, however they ask.
    const refused = await errorOf(approve('hrexec', approvalId));
    expect(refused).toBeInstanceOf(Error);
    expect(await state('hrexec', created.id)).toBe('submitted');

    // The head of Engineering (resolver `department_head`), then HR (a different person).
    await approve('manager', approvalId);
    expect(await state('hrexec', created.id)).toBe('submitted');
    await approve('hradmin', approvalId);
    expect(await state('hrexec', created.id)).toBe('approved');

    const detail = await as('hradmin', (s) => getRequestDetail(s, approvalId));
    const decided = detail.steps.filter((step) => step.status === 'approved').map((s) => s.name);
    expect(decided).toEqual(['Department head', 'HR review']);
    // Every change is on the audit trail.
    const audit = await t.client.pool.query(
      `select action from audit_log where entity_type = 'recruitment.requisition' and entity_id = $1 order by seq`,
      [created.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining([
        'create',
        'recruitment.requisition.submit',
        'recruitment.requisition.approve',
      ]),
    );

    // Closed out for the next test: only one open requisition per seat.
    await as('hradmin', (s) => cancelRequisition(s, created.id, 'Test: seat needed again'));
    expect(await state('hradmin', created.id)).toBe('cancelled');
  });

  it('the director step applies at or above the grade threshold, and the threshold is workflow data', async () => {
    const procurement = await seat('POS-0010'); // Procurement Manager, grade L3 (rank 3)
    const created = await as('hradmin', (s) => createRequisition(s, draftFor(procurement)));
    await as('hradmin', (s) => submitRequisition(s, created.id));
    const approvalId = await approvalOf('hradmin', created.id);

    // The head seat is vacant, so the resolver passes to the next acting seat up: the CEO login.
    await approve('director', approvalId);
    await approve(hr2, approvalId); // HR (hradmin made the request)
    expect(await state('hradmin', created.id)).toBe('submitted'); // L3 is at the threshold: director step
    const detail = await as('hradmin', (s) => getRequestDetail(s, approvalId));
    expect(detail.steps.find((step) => step.name === 'Director approval')?.status).toBe('active');
    await approve(director2, approvalId);
    expect(await state('hradmin', created.id)).toBe('approved');

    // The same junior seat that needed no director now needs one: the threshold changed in the
    // workflow definition (data), with no code change.
    expect(DEMO_DIRECTOR_GRADE_RANK).toBe(3);
    const admin = await t.actor('admin');
    await withScope(t.client.db, admin, (s) =>
      saveWorkflow(s, {
        entityType: 'recruitment.requisition',
        name: `${REQUISITION_WORKFLOW_NAME} (threshold L6)`,
        effectiveFrom: new Date(Date.now() - 60_000),
        fallbackRoleKey: 'hr_admin',
        steps: [
          { name: 'Department head', approver: { kind: 'resolver', ref: 'department_head' } },
          { name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' } },
          {
            name: 'Director approval',
            approver: { kind: 'role', ref: 'director' },
            conditions: [{ fact: 'gradeRank', op: 'lte', value: 6 }],
          },
        ],
      }),
    );
    const design = await seat('POS-0006');
    const junior = await as('hrexec', (s) => createRequisition(s, draftFor(design)));
    await as('hrexec', (s) => submitRequisition(s, junior.id));
    const juniorApproval = await approvalOf('hrexec', junior.id);
    await approve('manager', juniorApproval);
    await approve('hradmin', juniorApproval);
    expect(await state('hrexec', junior.id)).toBe('submitted');
    await approve('director', juniorApproval);
    expect(await state('hrexec', junior.id)).toBe('approved');
    await as('hradmin', (s) => cancelRequisition(s, junior.id, 'Test: done with this one'));
  });

  it('allows one open requisition per seat, in the service and in the database', async () => {
    const procurement = await seat('POS-0010'); // still has the approved requisition from above
    const again = await errorOf(as('hradmin', (s) => createRequisition(s, draftFor(procurement))));
    expect(again).toMatchObject({ code: 'errors.recruitment.requisition.seatTaken' });

    // Even a direct write cannot make a second open one.
    const existing = await t.client.pool.query(
      `select * from requisitions where position_id = $1 and state = 'approved'`,
      [procurement],
    );
    const row = existing.rows[0]!;
    const insert = t.client.pool.query(
      `insert into requisitions (org_id, number, position_id, state, reason, title, department_id, grade_id,
         budget_min_paise, budget_max_paise, target_join_date, justification)
       values ($1, 'REQ/TEST/DUP', $2, 'draft', 'new_seat', 'Dup', $3, $4, 1, 2, '2030-01-01', 'duplicate')`,
      [row.org_id, procurement, row.department_id, row.grade_id],
    );
    await expect(insert).rejects.toThrow(/requisitions_one_open_per_seat_uq/);

    // Once it is cancelled (final), the seat is free again.
    await as('hradmin', (s) => cancelRequisition(s, row.id, 'Test: free the seat'));
    const fresh = await as('hradmin', (s) => createRequisition(s, draftFor(procurement)));
    expect(fresh.state).toBe('draft');
    await as('hradmin', (s) => cancelRequisition(s, fresh.id, 'Test: free the seat'));
  });

  it('a department-scoped user sees and acts on their own department only', async () => {
    const procurement = await seat('POS-0010'); // Procurement: not Engineering
    const design = await seat('POS-0006');
    const other = await as('hradmin', (s) => createRequisition(s, draftFor(procurement)));
    const mine = await as(engManager, (s) => createRequisition(s, draftFor(design)));

    const visible = await as(engManager, (s) => listRequisitions(s));
    expect(visible.map((r) => r.id)).toContain(mine.id);
    expect(visible.map((r) => r.id)).not.toContain(other.id);
    expect(visible.every((r) => r.departmentId === t.id('department:ENG'))).toBe(true);

    expect(await errorOf(as(engManager, (s) => getRequisition(s, other.id)))).toBeInstanceOf(
      NotFoundError,
    );
    expect(
      await errorOf(
        as(engManager, (s) =>
          updateRequisition(s, other.id, { justification: 'Changed without right.' }),
        ),
      ),
    ).toBeInstanceOf(NotFoundError);
    expect(await errorOf(as(engManager, (s) => submitRequisition(s, other.id)))).toBeInstanceOf(
      NotFoundError,
    );
    expect(
      await errorOf(as(engManager, (s) => cancelRequisition(s, other.id, 'Not mine to cancel'))),
    ).toBeInstanceOf(NotFoundError);
    // Raising one for a seat outside the department is refused too.
    expect(
      await errorOf(as(engManager, (s) => createRequisition(s, { ...draftFor(procurement) }))),
    ).toBeInstanceOf(Error);
    // They cannot hold, close or fill even their own: those need the manage permission.
    expect(await errorOf(as(engManager, (s) => holdRequisition(s, mine.id)))).toBeInstanceOf(
      AccessDeniedError,
    );
    await as('hradmin', (s) => cancelRequisition(s, other.id, 'Test: cleanup'));
    await as(engManager, (s) => cancelRequisition(s, mine.id, 'Test: cleanup'));
  });

  it('sent back for changes returns to draft with the comment; resubmitting starts again; then an opening can follow', async () => {
    const design = await seat('POS-0006');
    const created = await as(engManager, (s) => createRequisition(s, draftFor(design)));
    await as(engManager, (s) => submitRequisition(s, created.id));
    const approvalId = await approvalOf(engManager, created.id);
    await as('manager', (s) =>
      sendBackRequest(s, approvalId, { comment: 'Please reduce the budget range.' }),
    );
    const returned = await as(engManager, (s) => getRequisition(s, created.id));
    expect(returned.state).toBe('draft');
    expect(returned.returnedComment).toBe('Please reduce the budget range.');
    expect(returned.can.edit).toBe(true);

    await as(engManager, (s) => updateRequisition(s, created.id, { budgetMaxPaise: '78000000' }));
    await as(engManager, (s) => submitRequisition(s, created.id));
    const again = await as(engManager, (s) => getRequisition(s, created.id));
    expect(again.state).toBe('submitted');
    expect(again.returnedComment).toBeNull();
    expect(again.approvalRequestId).toBe(approvalId); // the same request, a new round
    // The workflow in force still has the L6 director step (threshold changed in the test above).
    await approve('manager', approvalId);
    await approve('hradmin', approvalId);
    await approve('director', approvalId);
    expect(await state('hradmin', created.id)).toBe('approved');
    approvedDesign = created.id;
  });

  it('an opening exists only for an approved requisition', async () => {
    // A draft requisition cannot get an opening, by the service or by the database.
    const procurement = await seat('POS-0010');
    const draft = await as('hradmin', (s) => createRequisition(s, draftFor(procurement)));
    expect(
      await errorOf(as('hradmin', (s) => createOpening(s, { requisitionId: draft.id }))),
    ).toMatchObject({
      code: 'errors.recruitment.opening.requisitionNotApproved',
    });
    const raw = t.client.pool.query(
      `insert into job_openings (org_id, requisition_id, position_id, department_id, public_title, summary, location_label)
       values ($1, $2, $3, $4, 'x', 'y', 'z')`,
      [t.orgId, draft.id, procurement, t.id('department:PROC')],
    );
    await expect(raw).rejects.toThrow(/needs an approved requisition/);
    await as('hradmin', (s) => cancelRequisition(s, draft.id, 'Test: cleanup'));
  });

  it('creates, edits, publishes and closes an opening from an approved requisition', async () => {
    const demo = (await as('hradmin', (s) => listRequisitions(s, { states: ['approved'] }))).find(
      (r) => r.number === 'REQ/DEMO/0001', // the seeded one (Quality Engineer)
    )!;
    const existing = await as('hradmin', (s) => getOpening(s, demo!.openingId!));
    expect(existing.status).toBe('published');
    expect(existing.publicPath).toBe('/careers/quality-engineer-ahmedabad-demo');

    // The approved requisition for the design seat gets its own opening.
    const req = { id: approvedDesign };
    const opening = await as('hradmin', (s) =>
      createOpening(s, { requisitionId: req.id, jd: { source: 'none' } }),
    );
    expect(opening.status).toBe('draft');
    expect(opening.slug).toBeNull();
    expect(
      await errorOf(as('hradmin', (s) => createOpening(s, { requisitionId: req.id }))),
    ).toMatchObject({
      code: 'errors.recruitment.opening.exists',
    });

    // Cannot publish until it has what candidates need.
    const incomplete = await errorOf(as('hradmin', (s) => publishOpening(s, opening.id)));
    expect(incomplete).toMatchObject({ code: 'errors.recruitment.opening.incomplete' });
    await as('hradmin', (s) =>
      updateOpening(s, opening.id, {
        summary: 'Design solar plants with a small, friendly engineering team.',
        locationLabel: 'Pune Head Office',
        keyRequirements: ['B.E. in Electrical engineering'],
      }),
    );
    // The job description may come from the library, as a frozen copy of one version.
    const library = await t.client.pool.query(
      `select v.id from jd_template_versions v join jd_templates j on j.id = v.template_id where j.name = 'Design Engineer'`,
    );
    await as('hradmin', (s) =>
      applyJobDescription(s, opening.id, {
        source: 'template',
        templateVersionId: library.rows[0].id,
      }),
    );
    const published = await as('hradmin', (s) => publishOpening(s, opening.id));
    expect(published.status).toBe('published');
    expect(published.slug).toMatch(/^design-engineer-[a-z0-9]{4}$/);
    expect(published.jdSource).toBe('template:Design Engineer:v1');
    // A published opening is frozen apart from its closing date.
    expect(
      await errorOf(
        as('hradmin', (s) => updateOpening(s, opening.id, { publicTitle: 'Another title' })),
      ),
    ).toMatchObject({ code: 'errors.recruitment.opening.frozen' });
    await as('hradmin', (s) => updateOpening(s, opening.id, { closesOn: inDays(30) }));

    // The opening closes with its requisition: held, resumed, then filled.
    await as('hradmin', (s) => holdRequisition(s, req.id));
    expect((await as('hradmin', (s) => getOpening(s, opening.id))).status).toBe('unpublished');
    await as('hradmin', (s) => resumeRequisition(s, req.id));
    await as('hradmin', (s) => publishOpening(s, opening.id));
    expect((await as('hradmin', (s) => getOpening(s, opening.id))).publicPath).toBe(
      `/careers/${published.slug}`, // the address never changes once it exists
    );
    await as('hradmin', (s) => markRequisitionFilled(s, req.id));
    const closed = await as('hradmin', (s) => getOpening(s, opening.id));
    expect(closed.status).toBe('closed');
    expect((await as('hradmin', (s) => getRequisition(s, req.id))).state).toBe('filled');
    // A closed requisition cannot be closed again.
    expect(
      await errorOf(as('hradmin', (s) => closeRequisition(s, req.id, 'again'))),
    ).toBeInstanceOf(Error);
  });

  it('flags an approved requisition whose seat stops being vacant', async () => {
    const demo = (await as('hradmin', (s) => listRequisitions(s, { states: ['approved'] }))).find(
      (r) => r.number === 'REQ/DEMO/0001',
    )!;
    expect(demo!.seatFlag).toBeNull();
    const quality = await seat('POS-0013');
    const person = await as('hradmin', (s) => createPerson(s, { fullName: 'Quincy Demo-Joiner' }));
    await as('hradmin', (s) =>
      startEmployment(s, { personId: person.id, positionId: quality, startDate: inDays(-1) }),
    );
    const flagged = await as('hradmin', (s) => getRequisition(s, demo!.id));
    expect(flagged.seatFlag).toBe('held');
  });

  it('proposes a new seat through the organisation change process before an opening can exist', async () => {
    const engHead = await seat('POS-0004');
    const draft = await as('hradmin', (s) =>
      createRequisition(s, {
        newSeat: {
          title: 'Solar Performance Analyst',
          departmentId: t.id('department:ENG'),
          gradeId: t.id('grade:L5'),
          legalEntityId: t.id('entity:DHE'),
          locationId: t.id('location:PUN-HO'),
          reportsToPositionId: engHead,
        },
        budgetMinPaise: '50000000',
        budgetMaxPaise: '70000000',
        targetJoinDate: inDays(120),
        justification: 'A new analyst seat to track plant performance after handover.',
      }),
    );
    expect(draft.positionId).toBeNull();
    expect(draft.reason).toBe('new_seat');
    await as('hradmin', (s) => submitRequisition(s, draft.id));
    const submitted = await as('hradmin', (s) => getRequisition(s, draft.id));
    expect(submitted.newSeatStatus).toBe('pending');

    const approvalId = submitted.approvalRequestId!;
    await approve('manager', approvalId);
    await approve(hr2, approvalId);
    await approve('director', approvalId);
    // The requisition is approved but the seat does not exist yet: no opening.
    expect(await state('hradmin', draft.id)).toBe('approved');
    expect(
      await errorOf(as('hradmin', (s) => createOpening(s, { requisitionId: draft.id }))),
    ).toMatchObject({
      code: 'errors.recruitment.opening.seatNotReady',
    });
    // Approving the seat's own change (by a different person) creates it.
    const change = (await as('hradmin', (s) => listChangeRequests(s))).find(
      (c) => c.label === 'Solar Performance Analyst',
    )!;
    expect(change.status).toBe('pending');
    await approve(hr2, change.approvalRequestId!);
    const linked = await as('hradmin', (s) => getRequisition(s, draft.id));
    expect(linked.positionId).not.toBeNull();
    expect(linked.positionCode).toMatch(/^POS-\d{4}$/);
    const opening = await as('hradmin', (s) =>
      createOpening(s, { requisitionId: draft.id, jd: { source: 'none' } }),
    );
    expect(opening.positionId).toBe(linked.positionId);
  });

  it('starts a draft from the seat alone, reuses an open one, and will not send an incomplete draft', async () => {
    const procurement = await seat('POS-0010');
    const started = await as('hradmin', (s) => startRequisitionFromSeat(s, procurement));
    expect(started).toMatchObject({ created: true, state: 'draft' });
    const again = await as('hradmin', (s) => startRequisitionFromSeat(s, procurement));
    expect(again).toMatchObject({ id: started.id, created: false });
    const view = await as('hradmin', (s) => getRequisition(s, started.id));
    expect(view.budgetMaxPaise).toBe('0');
    expect(view.title).toBe('Procurement Manager');
    expect(await errorOf(as('hradmin', (s) => submitRequisition(s, started.id)))).toMatchObject({
      code: 'errors.recruitment.requisition.incomplete',
    });
    await as('hradmin', (s) =>
      updateRequisition(s, started.id, {
        budgetMinPaise: '90000000',
        budgetMaxPaise: '120000000',
        justification: 'Procurement is running without a manager and orders are late.',
      }),
    );
    expect((await as('hradmin', (s) => getRequisition(s, started.id))).budgetMaxPaise).toBe(
      '120000000',
    );
    // A budget range must make sense.
    expect(
      await errorOf(
        as('hradmin', (s) => updateRequisition(s, started.id, { budgetMinPaise: '130000000' })),
      ),
    ).toMatchObject({ code: 'errors.recruitment.requisition.badBudget' });
    await as('hradmin', (s) => cancelRequisition(s, started.id, 'Test: cleanup'));
  });

  it('the seeded demo requisitions came through the real process: a maker and a complete approval trail', async () => {
    const all = await as('hradmin', (s) => listRequisitions(s));
    const demo = all.find((r) => r.number === 'REQ/DEMO/0001')!;
    expect(demo.state).toBe('approved');
    expect(demo.createdByName).toBe('Meera Demo-Kulkarni');
    expect(demo.approvalRequestId).not.toBeNull();
    const detail = await as('hradmin', (s) => getRequestDetail(s, demo.approvalRequestId!));
    expect(detail.request.status).toBe('approved');
    expect(detail.steps.filter((x) => x.status === 'approved').map((x) => x.name)).toEqual([
      'Department head',
      'HR review',
    ]);
    const closed = all.find((r) => r.number === 'REQ/DEMO/0002')!;
    expect(closed.state).toBe('closed');
    expect(closed.createdByName).toBe('Rohan Demo-Iyer');
  });
});
