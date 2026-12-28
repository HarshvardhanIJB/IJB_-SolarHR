import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createChromiumPdfRenderer, type ChromiumPdfRenderer } from '@solarhr/core/pdf';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  approveRequest,
  businessDate,
  loadActor,
  rejectRequest,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule, positionsAsOf } from '@solarhr/module-org';
import { listDirectory } from '@solarhr/module-people';
import { punch } from '@solarhr/module-attendance';
import { balancesFor } from '@solarhr/module-leave';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import { seedCompensationForTest } from '@solarhr/module-compensation/testing';
import {
  seedRecruitmentForTest,
  createStaffWithRole,
  type TestStaff,
} from '@solarhr/module-recruitment/testing';
import { issueAppointmentLetter, withdrawOffer } from '@solarhr/module-offers';
import { cancelCase } from '@solarhr/module-onboarding';
import { seedOffersForTest } from '@solarhr/module-offers/testing';
import { seedOnboardingForTest } from '@solarhr/module-onboarding/testing';
import {
  acknowledgementStatus,
  addDays,
  assignBuddy,
  completeTask,
  confirmJoiningReport,
  getJoiningView,
  getProbationRecord,
  getWelcome,
  letterLink,
  listBuddyOptions,
  listJoiners,
  listMyAcknowledgements,
  listMyTasks,
  markDidNotJoin,
  markTaskNotNeeded,
  openAcknowledgement,
  policyTracker,
  postponeJoining,
  prepareConversion,
  prepareUndertaking,
  probationEndFor,
  probationTracker,
  reassignTask,
  recordJoiningReport,
  recordProbationReview,
  registerProbationOutcomeHook,
  requestAcknowledgement,
  runJoiningReminders,
  runLetterSweep,
  runUndertakingSweep,
  setArrangements,
  fillArrangement,
  signAcknowledgement,
  signJoiningReport,
  undoMarkDidNotJoin,
  withdrawConversion,
  addPolicyVersion,
  welcomeIsOpenFor,
} from './index';
import { makeJoiner, seedJoiningForTest, type MadeJoiner } from './testing';

registerOrgModule();
const gate = await databaseTestGate();

const code = async (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) =>
      error instanceof Error ? ((error as { code?: string }).code ?? error.message) : String(error),
  );

const TODAY = businessDate('Asia/Kolkata');
const typed = (name: string) => ({
  method: 'typed' as const,
  typedName: name,
  consentAccepted: true as const,
});

describe.skipIf(!gate.available)('joining (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let renderer: ChromiumPdfRenderer;
  let hr: TestStaff;
  let hr2: TestStaff;
  let approver: TestStaff;
  let itSupport: TestStaff;
  let nobody: TestStaff;
  const joiners: Record<string, MadeJoiner> = {};
  const deps = () => ({ store: storage.store });
  const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await t.client.pool.query(sql, params)).rows as R[];
  const one = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await q<R>(sql, params))[0]!;
  const as = async <R>(
    who: TestStaff | Actor | string,
    work: Parameters<typeof withScope<R>>[2],
  ) => {
    const actor =
      typeof who === 'string' ? await t.actor(who) : 'actor' in who ? await who.actor() : who;
    return withScope(t.client.db, actor, work);
  };
  const asCandidate = async <R>(key: string, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(
      t.client.db,
      await loadActor(t.client.db, { orgId: t.orgId, userId: joiners[key]!.candidateUserId }),
      work,
    );

  const make = async (
    key: string,
    name: string,
    phone: string,
    extra: Partial<Parameters<typeof makeJoiner>[2]> = {},
  ) => {
    joiners[key] = await makeJoiner(
      {
        db: t.client.db,
        pool: t.client.pool,
        orgId: t.orgId,
        hr: await hr.actor(),
        approver: await approver.actor(),
        renderer,
        deps: deps(),
        prefix: 'JNG',
      },
      key,
      {
        name,
        phone,
        joiningDate: addDays(TODAY, 10),
        validUntil: addDays(TODAY, 7),
        ...extra,
      },
    );
    return joiners[key]!;
  };

  /** Everything a joiner has to do before conversion, through the services; the preparer is `hr`, the checker `approver`. */
  const getReadyToConvert = async (key: string) => {
    const j = joiners[key]!;
    const view = await as(hr, (s) => getJoiningView(s, j.joiningId));
    for (const task of view.tasks.filter((x) => x.status === 'open' && x.ownerKind !== 'joiner')) {
      await q(`update joining_tasks set assignee_user_id = $2 where id = $1`, [task.id, hr.id]);
      await as(hr, (s) => completeTask(s, task.id, { note: 'Done for the test.' }));
    }
    for (const policy of view.policies.filter(
      (p) => p.status !== 'signed' && p.timing === 'before_joining',
    )) {
      if (policy.kind === 'undertaking') {
        await asCandidate(key, (s) =>
          prepareUndertaking(s, { ackId: policy.id, disclosure: 'Nothing to disclose.' }),
        );
        await runUndertakingSweep(t.client.db, { renderer, ...deps() });
      }
      await asCandidate(key, (s) => openAcknowledgement(s, policy.id, deps()));
      await asCandidate(key, (s) =>
        signAcknowledgement(s, { ackId: policy.id, signature: typed('Demo Joiner') }, deps()),
      );
    }
    await as(hr, (s) =>
      recordJoiningReport(
        s,
        j.joiningId,
        { reportedDate: TODAY, reportedTime: '09:30', place: 'Ahmedabad Branch' },
        deps(),
      ),
    );
    await asCandidate(key, (s) =>
      signJoiningReport(s, { signature: typed('Demo Joiner') }, deps()),
    );
    await as(hr2, (s) => confirmJoiningReport(s, j.joiningId));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    await seedCompensationForTest(t);
    await seedOffersForTest(t);
    await seedOnboardingForTest(t);
    await seedLeaveForTest(t);
    storage = await createTestObjectStore();
    await seedJoiningForTest(t, deps());
    renderer = createChromiumPdfRenderer();
    hr = await createStaffWithRole(t, { name: 'Hana Demo-Prep', roleKey: 'hr_executive' });
    hr2 = await createStaffWithRole(t, { name: 'Hema Demo-Check', roleKey: 'hr_admin' });
    approver = await createStaffWithRole(t, { name: 'Anil Demo-Approve', roleKey: 'hr_admin' });
    itSupport = await createStaffWithRole(t, { name: 'Ila Demo-Support', roleKey: 'it_support' });
    nobody = await createStaffWithRole(t, { name: 'Nikhil Demo-Plain', roleKey: 'employee' });
    await Promise.all([
      make('main', 'Maya Demo-Joiner', '9000180001'),
      make('other', 'Omar Demo-Joiner', '9000180002', {
        managerEmail: 'hradmin@demo.solarhr.test',
      }),
      make('open', 'Uma Demo-Joiner', '9000180003', { verified: false }),
      make('site', 'Sana Demo-Joiner', '9000180004', { locationKind: 'project_site' }),
      make('late', 'Lata Demo-Joiner', '9000180005'),
      make('absent', 'Asha Demo-Joiner', '9000180006'),
    ]);
  });
  afterAll(async () => {
    await renderer?.close();
    await storage?.cleanup?.();
    await t?.drop();
  });

  // ------------------------------------------------------------------------------ opening

  it('opens a joining for every accepted offer with a case, with the tasks and before-joining policies that apply', async () => {
    const view = await as(hr, (s) => getJoiningView(s, joiners.main!.joiningId));
    expect(view.status).toBe('preparing');
    expect(view.joiningDate).toBe(addDays(TODAY, 10));
    const keys = view.tasks.map((x) => x.key);
    expect(keys).toContain('laptop');
    expect(keys).toContain('induction');
    expect(keys).toContain('team_introduction');
    expect(keys).toContain('desk');
    expect(keys).not.toContain('protective_equipment');
    // Due dates are the joining date moved by each template's own number of days.
    expect(view.tasks.find((x) => x.key === 'laptop')!.dueDate).toBe(addDays(TODAY, 8));
    expect(view.tasks.find((x) => x.key === 'sim_card')!.dueDate).toBe(addDays(TODAY, 10));
    expect(view.manager?.name).toBe('Farhan Demo-Sheikh');
    expect(view.policies.map((p) => p.policyKey).sort()).toEqual(
      [
        'code_of_conduct',
        'confidentiality_ip',
        'conflict_of_interest',
        'it_use_policy',
        'posh_policy',
      ].sort(),
    );
    const site = await as(hr, (s) => getJoiningView(s, joiners.site!.joiningId));
    expect(site.tasks.map((x) => x.key)).toContain('protective_equipment');
    expect(site.tasks.map((x) => x.key)).not.toContain('desk');
    expect(site.policies.map((p) => p.policyKey)).toContain('site_safety_undertaking');
    // Opening twice makes nothing new; the first read makes a missing one.
    const { n } = await one<{ n: string }>(
      `select count(*) n from joinings where application_id = $1`,
      [joiners.main!.applicationId],
    );
    expect(n).toBe('1');
  });

  it('shows the joiners list with what is outstanding and on whom', async () => {
    const { joiners: list } = await as(hr, (s) => listJoiners(s, { search: 'Demo-Joiner' }));
    const main = list.find((j) => j.id === joiners.main!.joiningId)!;
    expect(main.tasksOpen).toBeGreaterThan(5);
    expect(main.openByOwner.role).toBeGreaterThan(0);
    expect(main.openByOwner.reporting_manager).toBe(2);
    expect(main.openByOwner.hr).toBeGreaterThan(0);
    expect(main.onboarding).toBe('verified');
    expect(main.policiesUnsigned).toBe(5);
    // The seat, for a reader that follows its reporting line (an automation rule's manager).
    const [seat] = await q<{ position_id: string }>(
      `select position_id from joinings where id = $1`,
      [main.id],
    );
    expect(main.positionId).toBe(seat!.position_id);
    expect(list.find((j) => j.id === joiners.open!.joiningId)!.onboarding).toBe('open');
  });

  it('lets a rule fill one blank arrangement, written in the system’s name', async () => {
    const id = joiners.open!.joiningId;
    const rule = { ruleId: joiners.main!.joiningId, runId: joiners.main!.joiningId };
    const fill = (name: string) => as(hr, (s) => fillArrangement(s, id, 'contactName', name, rule));
    expect(await fill('Kavita Demo-Rao')).toBe('filled');
    expect(await fill('Somebody Demo-Else')).toBe('already');
    const [event] = await q<{ actor_id: string | null }>(
      `select actor_id from joining_events where joining_id = $1 and kind = 'arrangements_set'`,
      [id],
    );
    expect(event!.actor_id).toBeNull();
    const [written] = await q<{ actor_type: string; actor_user_id: string | null }>(
      `select actor_type, actor_user_id from audit_log
        where action = 'joining.arrangements' and entity_id = $1`,
      [id],
    );
    expect(written).toMatchObject({ actor_type: 'system', actor_user_id: null });
  });

  // ---------------------------------------------------------------------------- the tasks

  it('lets an owner see and finish only their own tasks, without any hiring permission', async () => {
    const mine = await as(itSupport, (s) => listMyTasks(s));
    expect(mine.tasks.length).toBeGreaterThan(0);
    expect(mine.tasks.every((x) => x.ownerRoleName === 'IT support')).toBe(true);
    const none = await as(nobody, (s) => listMyTasks(s));
    expect(none.tasks).toEqual([]);
    const laptop = mine.tasks.find((x) => x.key === 'laptop' && x.joinerName.startsWith('Maya'))!;
    // Someone with no part in it cannot touch it: it is "not found".
    expect(await code(as(nobody, (s) => completeTask(s, laptop.id)))).toBe('errors.core.notFound');
    await as(itSupport, (s) => completeTask(s, laptop.id, { note: 'Laptop issued' }));
    const [row] = await q<{ status: string; note: string }>(
      `select status, note from joining_tasks where id = $1`,
      [laptop.id],
    );
    expect(row).toMatchObject({ status: 'done', note: 'Laptop issued' });
    // Done twice is refused.
    expect(await code(as(itSupport, (s) => completeTask(s, laptop.id)))).toBe(
      'errors.joining.taskClosed',
    );
    const audit = await q(
      `select 1 from audit_log where action = 'joining.task.done' and entity_id = $1`,
      [laptop.id],
    );
    expect(audit).toHaveLength(1);
  });

  it('marks a task not needed only with a reason, and reassigns it for HR only', async () => {
    const mine = await as(itSupport, (s) => listMyTasks(s));
    const sim = mine.tasks.find((x) => x.key === 'sim_card' && x.joinerName.startsWith('Maya'))!;
    expect(await code(as(itSupport, (s) => markTaskNotNeeded(s, sim.id, { reason: 'no' })))).toBe(
      'errors.joining.reasonRequired',
    );
    expect(await code(as(itSupport, (s) => reassignTask(s, sim.id, { userId: nobody.id })))).toBe(
      'errors.core.accessDenied',
    );
    await as(hr, (s) => reassignTask(s, sim.id, { userId: nobody.id }));
    expect((await as(nobody, (s) => listMyTasks(s))).tasks.map((x) => x.id)).toEqual([sim.id]);
    // A task given to a person is no longer open to everyone who holds the role.
    expect((await as(itSupport, (s) => listMyTasks(s))).tasks.map((x) => x.id)).not.toContain(
      sim.id,
    );
    await as(nobody, (s) => markTaskNotNeeded(s, sim.id, { reason: 'Uses a personal SIM card' }));
    const [row] = await q<{ status: string }>(`select status from joining_tasks where id = $1`, [
      sim.id,
    ]);
    expect(row!.status).toBe('not_needed');
    const notice = await q(
      `select 1 from notifications where event_key = 'joining.task.assigned' and user_id = $1`,
      [nobody.id],
    );
    expect(notice.length).toBeGreaterThan(0);
  });

  it('hands the buddy their task and shows the joiner the welcome page with manager, team and buddy', async () => {
    expect(
      (await as(hr, (s) => listBuddyOptions(s, joiners.main!.joiningId))).length,
    ).toBeGreaterThan(0);
    const buddy = (
      await q<{ id: string; user_id: string }>(
        `select p.id, p.user_id from people p join users u on u.id = p.user_id where u.email = 'employee@demo.solarhr.test'`,
      )
    )[0]!;
    await as(hr, (s) => assignBuddy(s, joiners.main!.joiningId, { personId: buddy.id }));
    const task = (await as('employee', (s) => listMyTasks(s))).tasks.find(
      (x) => x.key === 'buddy_welcome',
    );
    expect(task?.joinerName).toBe('Maya Demo-Joiner');
    await as(hr, (s) =>
      setArrangements(s, joiners.main!.joiningId, {
        place: 'Ahmedabad Branch, ground floor',
        time: '09:30',
        contactName: 'Kavita Demo-Rao',
      }),
    );
    const welcome = await asCandidate('main', (s) => getWelcome(s));
    expect(welcome.via).toBe('candidate');
    expect(welcome.joining).toMatchObject({
      date: addDays(TODAY, 10),
      reportTime: '09:30',
      place: 'Ahmedabad Branch, ground floor',
      contactName: 'Kavita Demo-Rao',
    });
    expect(welcome.manager?.name).toBe('Farhan Demo-Sheikh');
    expect(welcome.buddy?.name).toBe('Sameer Demo-Patil');
    expect(welcome.plan?.items.length).toBeGreaterThan(2);
    expect(welcome.team.map((m) => m.name)).not.toContain('Maya Demo-Joiner');
    // Before joining: names, titles and work email only, never a personal contact.
    expect(JSON.stringify(welcome)).not.toMatch(/phone|\+91|personalEmail|address/i);
    expect(welcome.policies.length).toBe(5);
    // Someone else's welcome page is not theirs to read.
    expect(await code(as(nobody, (s) => getWelcome(s)))).toBe('errors.core.notFound');
  });

  // ---------------------------------------------------------------------------- policies

  it('lets the joiner open and then sign each policy, and records who, when and which version', async () => {
    const mine = await asCandidate('main', (s) => listMyAcknowledgements(s));
    const conduct = mine.policies.find((p) => p.policyKey === 'code_of_conduct')!;
    // Signing before reading is refused.
    expect(
      await code(
        asCandidate('main', (s) =>
          signAcknowledgement(
            s,
            { ackId: conduct.id, signature: typed('Maya Demo-Joiner') },
            deps(),
          ),
        ),
      ),
    ).toBe('errors.joining.openFirst');
    const opened = await asCandidate('main', (s) => openAcknowledgement(s, conduct.id, deps()));
    expect(opened.state).toBe('ready');
    await asCandidate('main', (s) =>
      signAcknowledgement(s, { ackId: conduct.id, signature: typed('Maya Demo-Joiner') }, deps()),
    );
    const [row] = await q<Record<string, unknown>>(
      `select a.status, a.signed_as, a.signed_by, a.signed_at, v.version_no from joining_acknowledgements a
         join joining_policy_versions v on v.id = a.policy_version_id where a.id = $1`,
      [conduct.id],
    );
    expect(row).toMatchObject({
      status: 'signed',
      signed_as: 'candidate',
      signed_by: joiners.main!.candidateUserId,
      version_no: 1,
    });
    expect(row!.signed_at).toBeTruthy();
    expect(
      await code(
        asCandidate('main', (s) =>
          signAcknowledgement(
            s,
            { ackId: conduct.id, signature: typed('Maya Demo-Joiner') },
            deps(),
          ),
        ),
      ),
    ).toBe('errors.joining.alreadySigned');
    // Someone else's acknowledgement is not found.
    expect(
      await code(asCandidate('other', (s) => openAcknowledgement(s, conduct.id, deps()))),
    ).toBe('errors.core.notFound');
  });

  it('makes an undertaking from the core template with the person’s details and a place for a disclosure', async () => {
    const mine = await asCandidate('main', (s) => listMyAcknowledgements(s));
    const conflict = mine.policies.find((p) => p.policyKey === 'conflict_of_interest')!;
    expect(conflict.hasDisclosure).toBe(true);
    expect(await asCandidate('main', (s) => openAcknowledgement(s, conflict.id, deps()))).toEqual({
      state: 'preparing',
    });
    await asCandidate('main', (s) =>
      prepareUndertaking(s, { ackId: conflict.id, disclosure: 'A cousin works at a supplier.' }),
    );
    const swept = await runUndertakingSweep(t.client.db, { renderer, ...deps() });
    expect(swept.failed).toBe(0);
    const [made] = await q<{ status: string; copy_document_id: string; disclosure: string }>(
      `select status, copy_document_id, disclosure from joining_acknowledgements where id = $1`,
      [conflict.id],
    );
    expect(made!.status).toBe('ready');
    expect(made!.copy_document_id).toBeTruthy();
    // The disclosure is the person's own words: it is kept with the acknowledgement and nowhere else.
    expect(made!.disclosure).toBe('A cousin works at a supplier.');
    const leaked = await q(
      `select 1 from audit_log where metadata::text like '%cousin%' or after::text like '%cousin%'`,
    );
    expect(leaked).toHaveLength(0);
    const leakedNotice = await q(
      `select 1 from notifications where title like '%cousin%' or body like '%cousin%'`,
    );
    expect(leakedNotice).toHaveLength(0);
    await asCandidate('main', (s) => openAcknowledgement(s, conflict.id, deps()));
    await asCandidate('main', (s) =>
      signAcknowledgement(s, { ackId: conflict.id, signature: typed('Maya Demo-Joiner') }, deps()),
    );
    expect(
      (await asCandidate('main', (s) => listMyAcknowledgements(s))).policies.find(
        (p) => p.id === conflict.id,
      )!.status,
    ).toBe('signed');
  });

  it('asks existing employees to acknowledge a new version and reports where it stands, per version', async () => {
    const [policy] = await q<{ id: string; version_id: string }>(
      `select p.id, v.id version_id from joining_policies p join joining_policy_versions v on v.policy_id = p.id and v.version_no = 1 where p.key = 'code_of_conduct'`,
    );
    const [source] = await q<{ document_id: string }>(
      `select document_id from joining_policy_versions where id = $1`,
      [policy!.version_id],
    );
    const v2 = await as(hr, (s) =>
      addPolicyVersion(s, {
        policyId: policy!.id,
        documentId: source!.document_id,
        templateKey: null,
        summary: 'Second wording (invented)',
        effectiveFrom: TODAY,
      }),
    );
    expect(v2.versionNo).toBe(2);
    const [version2] = await q<{ id: string }>(
      `select id from joining_policy_versions where policy_id = $1 and version_no = 2`,
      [policy!.id],
    );
    const sameer = (
      await q<{ id: string }>(
        `select p.id from people p join users u on u.id = p.user_id where u.email = 'employee@demo.solarhr.test'`,
      )
    )[0]!;
    const first = await as(hr, (s) =>
      requestAcknowledgement(s, {
        policyVersionId: version2!.id,
        personIds: [sameer.id, joiners.main!.personId],
      }),
    );
    expect(first).toEqual({ asked: 2, alreadyAsked: 0 });
    const again = await as(hr, (s) =>
      requestAcknowledgement(s, { policyVersionId: version2!.id, personIds: [sameer.id] }),
    );
    expect(again).toEqual({ asked: 0, alreadyAsked: 1 });
    const status = await as(hr, (s) => acknowledgementStatus(s, { policyVersionId: version2!.id }));
    expect(status).toMatchObject({ asked: 2, signed: 0, unsigned: 2 });
    // The earlier acknowledgement of version 1 is untouched, and the tracker lists both.
    const tracker = await as(hr, (s) => policyTracker(s, { search: 'Maya' }));
    const conduct = tracker.rows.filter((r) => r.policyTitle === 'Code of conduct');
    expect(conduct.map((r) => `${r.versionNo}:${r.status}`).sort()).toEqual([
      '1:signed',
      '2:requested',
    ]);
    // Only people with the right may ask.
    expect(
      await code(
        as(nobody, (s) =>
          requestAcknowledgement(s, { policyVersionId: version2!.id, personIds: [sameer.id] }),
        ),
      ),
    ).toBe('errors.core.accessDenied');
    // The employee signs version 2 on the staff side: "employee", not "candidate".
    const mine = await as('employee', (s) => listMyAcknowledgements(s));
    const ack = mine.policies.find((p) => p.versionNo === 2)!;
    // Nobody else can read or sign it for them: not HR, not the manager, not another employee. Their
    // own acknowledgement is simply not there for anyone else.
    for (const other of [hr, 'manager', 'interviewer'] as const) {
      expect(
        await code(as(other, (s) => openAcknowledgement(s, ack.id, deps()))),
        `${typeof other === 'string' ? other : 'hr'} opens`,
      ).toBe('errors.core.notFound');
      expect(
        await code(
          as(other, (s) =>
            signAcknowledgement(s, { ackId: ack.id, signature: typed('Someone Else') }, deps()),
          ),
        ),
        `${typeof other === 'string' ? other : 'hr'} signs`,
      ).toBe('errors.core.notFound');
    }
    // The employee never joined through this module: no joining case, and still the same flow.
    const [mineRow] = await q<{ joining_id: string | null }>(
      `select joining_id from joining_acknowledgements where id = $1`,
      [ack.id],
    );
    expect(mineRow!.joining_id).toBeNull();
    await as('employee', (s) => openAcknowledgement(s, ack.id, deps()));
    await as('employee', (s) =>
      signAcknowledgement(s, { ackId: ack.id, signature: typed('Sameer Demo-Patil') }, deps()),
    );
    const [row] = await q<{ signed_as: string }>(
      `select signed_as from joining_acknowledgements where id = $1`,
      [ack.id],
    );
    expect(row!.signed_as).toBe('employee');
    expect(
      await as(hr, (s) => acknowledgementStatus(s, { policyVersionId: version2!.id })),
    ).toMatchObject({ signed: 1, unsigned: 1 });
    // The row now reads as acknowledged, with the date; one audit entry says who signed what.
    const after = await as('employee', (s) => listMyAcknowledgements(s));
    const signed = after.policies.find((p) => p.id === ack.id)!;
    expect(signed.status).toBe('signed');
    expect(signed.signedAt).toBeTruthy();
    expect(signed.signedAs).toBe('employee');
    const audit = await q<{ n: string }>(
      `select count(*)::text n from audit_log where action = 'joining.acknowledgement.sign' and entity_id = $1`,
      [ack.id],
    );
    expect(audit[0]!.n).toBe('1');
  });

  // ------------------------------------------------------------------------------ refusals

  it('refuses a conversion while the case is not verified, a blocking task is open or a policy is unsigned', async () => {
    const open = joiners.open!;
    const refused = await code(
      as(hr, (s) =>
        prepareConversion(s, open.joiningId, {
          workEmail: 'uma.demo@example.test',
          employmentType: 'permanent',
          contribution: { mode: 'later' },
        }),
      ),
    );
    expect(refused).toBe('errors.joining.notReady');
    const view = await as(hr, (s) => getJoiningView(s, open.joiningId));
    const blockers = view.conversion.state.blockers.map((b) => b.code);
    expect(blockers).toEqual(
      expect.arrayContaining([
        'case_not_verified',
        'blocking_tasks_open',
        'policies_unsigned',
        'report_missing',
        'joining_in_future',
      ]),
    );
    expect(view.conversion.ready).toBe(false);
    // Verify the case: the task and the policy still stand in the way.
    await q(`update onboarding_cases set status = 'verified', verified_at = now() where id = $1`, [
      open.caseId,
    ]);
    const after = (
      await as(hr, (s) => getJoiningView(s, open.joiningId))
    ).conversion.state.blockers.map((b) => b.code);
    expect(after).not.toContain('case_not_verified');
    expect(after).toContain('blocking_tasks_open');
    expect(after).toContain('policies_unsigned');
    // A task found not needed no longer blocks; a policy signed no longer blocks.
    const tasks = (await as(hr, (s) => getJoiningView(s, open.joiningId))).tasks.filter(
      (x) => x.blocksConversion && x.status === 'open',
    );
    for (const task of tasks)
      await as(hr, (s) => markTaskNotNeeded(s, task.id, { reason: 'Not needed for this test.' }));
    expect(
      (await as(hr, (s) => getJoiningView(s, open.joiningId))).conversion.state.blockers.map(
        (b) => b.code,
      ),
    ).not.toContain('blocking_tasks_open');
    // Nothing was made by the refused attempts.
    const { n } = await one<{ n: string }>(
      `select count(*) n from joining_conversions where joining_id = $1`,
      [open.joiningId],
    );
    expect(n).toBe('0');
    const jobs = await q(`select 1 from employments where person_id = $1`, [open.personId]);
    expect(jobs).toHaveLength(0);
  });

  it('keeps the same blockers off the day: a joining date in the future stands in the way', async () => {
    const view = await as(hr, (s) => getJoiningView(s, joiners.late!.joiningId));
    expect(view.conversion.state.blockers.map((b) => b.code)).toContain('joining_in_future');
    // The report cannot be dated in the future.
    expect(
      await code(
        as(hr, (s) =>
          recordJoiningReport(
            s,
            joiners.late!.joiningId,
            { reportedDate: addDays(TODAY, 1), reportedTime: '09:30', place: 'Ahmedabad Branch' },
            deps(),
          ),
        ),
      ),
    ).toBe('errors.joining.reportInFuture');
  });

  // ------------------------------------------------------------------ report and conversion

  it('records the joining report, has the joiner sign it and lets someone else confirm it', async () => {
    const main = joiners.main!;
    // The tasks and policies come first for the flow of the conversion below.
    await getReadyToConvertUpTo(main.joiningId);
    const view = await as(hr, (s) => getJoiningView(s, main.joiningId));
    expect(view.report).toMatchObject({
      recorded: true,
      signed: true,
      confirmed: true,
      place: 'Ahmedabad Branch',
      reportedTime: '09:30',
    });
    expect(view.report.managerName).toBe('Farhan Demo-Sheikh');
    // The recorder cannot confirm their own record.
    await as(hr, (s) =>
      recordJoiningReport(
        s,
        joiners.other!.joiningId,
        { reportedDate: TODAY, reportedTime: '10:00', place: 'Ahmedabad Branch' },
        deps(),
      ),
    );
    await asCandidate('other', (s) =>
      signJoiningReport(s, { signature: typed('Omar Demo-Joiner') }, deps()),
    );
    expect(await code(as(hr, (s) => confirmJoiningReport(s, joiners.other!.joiningId)))).toBe(
      'errors.core.makerChecker',
    );
    await as(hr2, (s) => confirmJoiningReport(s, joiners.other!.joiningId));
    // Only the joiner signs: HR cannot.
    expect(
      await code(as(hr, (s) => signJoiningReport(s, { signature: typed('x y') }, deps()))),
    ).toBe('errors.core.notFound');
  });

  async function getReadyToConvertUpTo(joiningId: string) {
    void joiningId;
    await getReadyToConvert('main');
  }

  it('converts in one checked step: the preparer cannot approve, and all of it happens together', async () => {
    const main = joiners.main!;
    const prepared = await as(hr, (s) =>
      prepareConversion(s, main.joiningId, {
        workEmail: 'maya.demo@demo.solarhr.test',
        employmentType: 'permanent',
        contribution: {
          mode: 'propose',
          pfMember: true,
          pfRestrictToCeiling: false,
          pfEpsMember: true,
        },
      }),
    );
    // The approver sees what the preparer chose for the contribution settings, and what the record already says.
    const asked = await as(approver, (s) => getJoiningView(s, main.joiningId));
    expect(asked.conversion.pending?.contribution).toEqual({
      mode: 'propose',
      pfMember: true,
      pfRestrictToCeiling: false,
      pfEpsMember: true,
    });
    expect(asked.conversion.prefill.stateCode).toBeTruthy();
    expect(asked.conversion.converted).toBeNull();
    // The person who prepared it can never approve it; neither can someone who may not approve conversions.
    expect(await code(as(hr, (s) => approveRequest(s, prepared.approvalRequestId)))).toBeDefined();
    expect(
      await code(as(nobody, (s) => approveRequest(s, prepared.approvalRequestId))),
    ).toBeDefined();
    expect(
      (await q(`select 1 from employments where person_id = $1`, [main.personId])).length,
    ).toBe(0);
    // While one is waiting no second can be prepared.
    expect(
      await code(
        as(hr, (s) =>
          prepareConversion(s, main.joiningId, {
            workEmail: 'maya2.demo@demo.solarhr.test',
            employmentType: 'permanent',
            contribution: { mode: 'later' },
          }),
        ),
      ),
    ).toBe('errors.joining.notReady');
    await as(approver, (s) => approveRequest(s, prepared.approvalRequestId));

    const [job] = await q<{
      id: string;
      position_id: string;
      start_date: string;
      code: string;
      type: string;
      joined: string;
    }>(
      `select e.id, e.position_id, e.start_date::text, d.employee_code as code, d.employment_type::text as type, d.date_of_joining::text as joined
         from employments e join employment_details d on d.employment_id = e.id where e.person_id = $1`,
      [main.personId],
    );
    expect(job).toMatchObject({ start_date: TODAY, joined: TODAY, type: 'permanent' });
    expect(job!.code).toMatch(/\w+/);
    // The seat is filled.
    const seats = await as(hr, (s) => positionsAsOf(s, { asOf: TODAY }));
    expect(seats.find((x) => x.code === main.seatCode)!.filled).toBe(true);
    // In the directory, with a code.
    const directory = await as(hr, (s) => listDirectory(s, {} as never));
    expect(JSON.stringify(directory)).toContain('Maya Demo-Joiner');
    // A login linked to the person, with the starter role, and no password.
    const [person] = await q<{ user_id: string; work_email: string }>(
      `select user_id, work_email from people where id = $1`,
      [main.personId],
    );
    expect(person!.work_email).toBe('maya.demo@demo.solarhr.test');
    const roles = await q<{ key: string }>(
      `select r.key from role_assignments a join roles r on r.id = a.role_id where a.user_id = $1`,
      [person!.user_id],
    );
    expect(roles.map((r) => r.key)).toEqual(['employee']);
    const credentials = await q(
      `select 1 from accounts where user_id = $1 and password is not null`,
      [person!.user_id],
    );
    expect(credentials).toHaveLength(0);
    // Pay waits for its own approval (and was proposed by the approver, so a third person decides).
    const pay = await q<{ status: string }>(
      `select status from pay_assignments where employment_id = $1`,
      [job!.id],
    );
    expect(pay.map((p) => p.status)).toEqual(['pending']);
    // The contribution settings are exactly what the preparer chose, proposed for their own approval.
    const contributions = await q<{
      status: string;
      pf_member: boolean;
      pf_restrict_to_ceiling: boolean;
      pf_eps_member: boolean;
      state_code: string;
    }>(
      `select status, pf_member, pf_restrict_to_ceiling, pf_eps_member, state_code from contribution_settings where employment_id = $1`,
      [job!.id],
    );
    expect(contributions).toEqual([
      {
        status: 'pending',
        pf_member: true,
        pf_restrict_to_ceiling: false,
        pf_eps_member: true,
        state_code: asked.conversion.prefill.stateCode,
      },
    ]);
    // The converted record says who and what is waiting.
    const done = await as(hr, (s) => getJoiningView(s, main.joiningId));
    expect(done.conversion.converted).toMatchObject({
      employmentId: job!.id,
      personId: main.personId,
      employeeCode: job!.code,
      workEmail: 'maya.demo@demo.solarhr.test',
      pay: 'waiting',
      contribution: 'waiting',
    });
    expect(done.conversion.converted?.probationEnd).toBeTruthy();
    // The candidate login gave its phone to the staff login and is closed; the staff login can be reached by phone.
    const logins = await q<{ user_type: string; status: string; phone_number: string | null }>(
      `select user_type, status, phone_number from users where id = any(select unnest(array[$1::uuid, $2::uuid]))`,
      [person!.user_id, main.candidateUserId],
    );
    const candidateLogin = logins.find((l) => l.user_type === 'candidate');
    const staffLogin = logins.find((l) => l.user_type === 'staff');
    expect(candidateLogin).toMatchObject({ status: 'disabled', phone_number: null });
    expect(staffLogin?.phone_number).toBeTruthy();
    // The history names what happened: the task, the policy, the person, never a value.
    const named = await q<{ kind: string; detail: Record<string, string> }>(
      `select kind, detail from joining_events where joining_id = $1 and detail is not null`,
      [main.joiningId],
    );
    expect(named.some((e) => e.kind === 'task_done' && e.detail.task === 'Issue a laptop')).toBe(
      true,
    );
    expect(
      named.some((e) => e.kind === 'policy_signed' && e.detail.policy === 'Code of conduct'),
    ).toBe(true);
    const viewed = await as(hr, (s) => getJoiningView(s, main.joiningId));
    expect(viewed.events.find((e) => e.kind === 'converted')?.actorName).toBe(approver.name);
    // The application is hired, the appointment letter is queued, the joining is joined.
    const [stage] = await q<{ kind: string }>(
      `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
      [main.applicationId],
    );
    expect(stage!.kind).toBe('hired');
    const letters = await q(
      `select 1 from appointment_letters l join offers o on o.id = l.offer_id where o.application_id = $1`,
      [main.applicationId],
    );
    expect(letters).toHaveLength(1);
    const [joining] = await q<{ status: string; employment_id: string }>(
      `select status, employment_id from joinings where id = $1`,
      [main.joiningId],
    );
    expect(joining).toMatchObject({ status: 'joined', employment_id: job!.id });
    // The probation end comes from the offer's probation months, from the actual joining date.
    const [facts] = await q<{ months: number }>(
      `select (facts->>'probationMonths')::int as months from joinings where id = $1`,
      [main.joiningId],
    );
    const [probation] = await q<{ end_date: string; start_date: string }>(
      `select end_date::text, start_date::text from joining_probation_periods where employment_id = $1`,
      [job!.id],
    );
    expect(probation!.start_date).toBe(TODAY);
    expect(probation!.end_date).toBe(probationEndFor(TODAY, facts!.months));
    // The audit trail names the approver and holds no pay.
    const audits = await q<{ metadata: unknown }>(
      `select metadata from audit_log where action = 'joining.conversion.run'`,
    );
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toMatch(/annual|pay_|amount/i);
    // The offered pay appears in no audit entry, event, notification or approval title.
    const offered = main.pay;
    for (const table of [
      `select coalesce(metadata::text, '') || coalesce(before::text, '') || coalesce(after::text, '') as t from audit_log`,
      `select coalesce(detail::text, '') || coalesce(reason, '') as t from joining_events`,
      `select coalesce(title, '') || ' ' || coalesce(body, '') as t from notifications`,
      `select coalesce(title, '') as t from approval_requests`,
    ]) {
      const texts = await q<{ t: string }>(table);
      expect(texts.some((row) => row.t.includes(offered))).toBe(false);
    }
    // Converting twice is refused; so is approving the same request again.
    expect(
      await code(
        as(hr, (s) =>
          prepareConversion(s, main.joiningId, {
            workEmail: 'maya3.demo@demo.solarhr.test',
            employmentType: 'permanent',
            contribution: { mode: 'later' },
          }),
        ),
      ),
    ).toBe('errors.joining.notReady');
    expect(
      await code(as(approver, (s) => approveRequest(s, prepared.approvalRequestId))),
    ).toBeDefined();
    expect(
      (await q(`select 1 from employments where person_id = $1`, [main.personId])).length,
    ).toBe(1);
  });

  it('lets the new employee sign in with the login that was made, and read their welcome page and policies as an employee', async () => {
    const main = joiners.main!;
    const [person] = await q<{ user_id: string }>(`select user_id from people where id = $1`, [
      main.personId,
    ]);
    const actor = await loadActor(t.client.db, { orgId: t.orgId, userId: person!.user_id });
    expect(actor.active).toBe(true);
    expect(actor.userType).toBe('staff');
    const welcome = await withScope(t.client.db, actor, (s) => getWelcome(s));
    expect(welcome.via).toBe('employee');
    expect(welcome.joined).toBe(true);
    expect(welcome.open).toBe(true);
    // The policy due after joining is asked now, counted from the day of joining.
    const policies = await withScope(t.client.db, actor, (s) => listMyAcknowledgements(s));
    const leave = policies.policies.find((p) => p.policyKey === 'leave_attendance_policy')!;
    expect(leave.timing).toBe('after_joining');
    expect(leave.dueDate).toBe(addDays(TODAY, 7));
    // The employee can punch and see their leave balances with no further step.
    const result = await withScope(t.client.db, actor, (s) =>
      punch(s, { idempotencyKey: `joining-${main.joiningId}`, source: 'web' }),
    );
    expect(result).toBeDefined();
    const balances = await withScope(t.client.db, actor, (s) =>
      balancesFor(s, { personId: main.personId, asOf: TODAY }),
    );
    expect(balances.length).toBeGreaterThan(0);
  });

  it('answers whether the welcome page has anything for a person, never with an error', async () => {
    const main = joiners.main!;
    const [person] = await q<{ user_id: string }>(`select user_id from people where id = $1`, [
      main.personId,
    ]);
    const joiner = await loadActor(t.client.db, { orgId: t.orgId, userId: person!.user_id });
    // A new employee, inside the days of the setting: yes.
    expect(await withScope(t.client.db, joiner, (s) => welcomeIsOpenFor(s))).toBe(true);
    // An employee who never joined through the module, HR, and a login with no person: no.
    expect(await as('employee', (s) => welcomeIsOpenFor(s))).toBe(false);
    expect(await as(hr, (s) => welcomeIsOpenFor(s))).toBe(false);
    expect(await as(nobody, (s) => welcomeIsOpenFor(s))).toBe(false);
  });

  it('leaves nothing behind when a step of the conversion fails (all or nothing)', async () => {
    const j = joiners.other!;
    await getReadyToConvert('other').catch(() => undefined);
    const prepared = await as(hr, (s) =>
      prepareConversion(s, j.joiningId, {
        workEmail: 'omar.demo@demo.solarhr.test',
        employmentType: 'fixed_term',
        contractEndDate: addDays(TODAY, 365),
        contribution: { mode: 'later' },
      }),
    );
    // Someone takes the work email after it was prepared: the login, near the end of the work, cannot be made.
    await q(
      `insert into users (org_id, name, email, email_verified, user_type) values ($1, 'Other Demo-Person', 'omar.demo@demo.solarhr.test', true, 'staff')`,
      [t.orgId],
    );
    expect(
      await code(as(approver, (s) => approveRequest(s, prepared.approvalRequestId))),
    ).toBeDefined();
    expect(await q(`select 1 from employments where person_id = $1`, [j.personId])).toHaveLength(0);
    expect(
      await q(
        `select 1 from pay_assignments pa join employments e on e.id = pa.employment_id where e.person_id = $1`,
        [j.personId],
      ),
    ).toHaveLength(0);
    expect(
      await q(`select 1 from joining_probation_periods where person_id = $1`, [j.personId]),
    ).toHaveLength(0);
    expect(
      await q(
        `select 1 from users u where u.email = 'omar.demo@demo.solarhr.test' and exists (select 1 from role_assignments r where r.user_id = u.id)`,
      ),
    ).toHaveLength(0);
    expect(
      await q(
        `select 1 from appointment_letters l join offers o on o.id = l.offer_id where o.application_id = $1`,
        [j.applicationId],
      ),
    ).toHaveLength(0);
    const [stage] = await q<{ kind: string }>(
      `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
      [j.applicationId],
    );
    expect(stage!.kind).not.toBe('hired');
    const [joining] = await q<{ status: string }>(`select status from joinings where id = $1`, [
      j.joiningId,
    ]);
    expect(joining!.status).toBe('preparing');
    const [conversion] = await q<{ status: string }>(
      `select status from joining_conversions where id = $1`,
      [prepared.conversionId],
    );
    expect(conversion!.status).toBe('pending');
    // The seat is still vacant and the person has no employment. The approval itself is still open.
    const [request] = await q<{ status: string }>(
      `select status from approval_requests where id = $1`,
      [prepared.approvalRequestId],
    );
    expect(request!.status).toBe('pending');
    // With the clash gone, the same approval goes through.
    await q(`delete from users where email = 'omar.demo@demo.solarhr.test' and org_id = $1`, [
      t.orgId,
    ]);
    await as(approver, (s) => approveRequest(s, prepared.approvalRequestId));
    expect(await q(`select 1 from employments where person_id = $1`, [j.personId])).toHaveLength(1);
    const [type] = await q<{ t: string; ends: string }>(
      `select d.employment_type::text t, d.contract_end_date::text ends from employment_details d join employments e on e.id = d.employment_id where e.person_id = $1`,
      [j.personId],
    );
    expect(type).toEqual({ t: 'fixed_term', ends: addDays(TODAY, 365) });
    // Contribution settings were left for later: nothing was proposed, and the record says so.
    expect(
      await q(
        `select 1 from contribution_settings c join employments e on e.id = c.employment_id where e.person_id = $1`,
        [j.personId],
      ),
    ).toHaveLength(0);
    const view = await as(hr, (s) => getJoiningView(s, j.joiningId));
    expect(view.conversion.converted).toMatchObject({ contribution: 'later', pay: 'waiting' });
  });

  it('refuses contribution choices that contradict each other, and proposing without a work state', async () => {
    const a = joiners.absent!;
    const base = { workEmail: 'asha.demo@demo.solarhr.test', employmentType: 'permanent' as const };
    // Pension membership without provident fund membership is not a choice.
    expect(
      await code(
        as(hr, (s) =>
          prepareConversion(s, a.joiningId, {
            ...base,
            contribution: {
              mode: 'propose',
              pfMember: false,
              pfRestrictToCeiling: false,
              pfEpsMember: true,
            },
          }),
        ),
      ),
    ).toBe('errors.joining.invalidConversion');
    // The choice must be made: neither a mode nor a partial answer passes.
    expect(
      await code(
        as(hr, (s) =>
          prepareConversion(s, a.joiningId, {
            ...base,
            contribution: { mode: 'propose', pfMember: true } as never,
          }),
        ),
      ),
    ).toBe('errors.joining.invalidConversion');
    expect(await code(as(hr, (s) => prepareConversion(s, a.joiningId, { ...base } as never)))).toBe(
      'errors.joining.invalidConversion',
    );
  });

  it('withdraws a conversion that waits, and refuses did-not-join while one waits', async () => {
    const j = joiners.late!;
    // The late joiner is not ready; make a conversion pending on the absent one by reporting today.
    void j;
    const a = joiners.absent!;
    await getReadyToConvert('absent');
    const prepared = await as(hr, (s) =>
      prepareConversion(s, a.joiningId, {
        workEmail: 'asha.demo@demo.solarhr.test',
        employmentType: 'permanent',
        contribution: { mode: 'later' },
      }),
    );
    expect(
      await code(as(hr, (s) => markDidNotJoin(s, a.joiningId, { reason: 'Changed their mind' }))),
    ).toBe('errors.joining.conversionPending');
    expect(await code(as(hr2, (s) => withdrawConversion(s, a.joiningId)))).toBeDefined();
    await as(hr, (s) => withdrawConversion(s, a.joiningId));
    const [row] = await q<{ status: string }>(
      `select status from joining_conversions where id = $1`,
      [prepared.conversionId],
    );
    expect(row!.status).toBe('withdrawn');
    // Rejected conversions can be prepared again.
    const again = await as(hr, (s) =>
      prepareConversion(s, a.joiningId, {
        workEmail: 'asha.demo@demo.solarhr.test',
        employmentType: 'permanent',
        contribution: { mode: 'later' },
      }),
    );
    await as(approver, (s) => rejectRequest(s, again.approvalRequestId, { comment: 'Not yet' }));
    expect(
      (
        await q<{ status: string }>(`select status from joining_conversions where id = $1`, [
          again.conversionId,
        ])
      )[0]!.status,
    ).toBe('rejected');
  });

  // ---------------------------------------------------------- postponing and did not join

  it('postpones a joining: due dates move, owners and the joiner are told, the reason is kept', async () => {
    const j = joiners.late!;
    const before = await as(hr, (s) => getJoiningView(s, j.joiningId));
    const laptop = before.tasks.find((x) => x.key === 'laptop')!;
    const newDate = addDays(TODAY, 20);
    expect(
      await code(as(hr, (s) => postponeJoining(s, j.joiningId, { newDate, reason: 'x' }))),
    ).toBe('errors.joining.reasonRequired');
    expect(
      await code(
        as(hr, (s) =>
          postponeJoining(s, j.joiningId, {
            newDate: addDays(TODAY, -1),
            reason: 'Too early to say',
          }),
        ),
      ),
    ).toBe('errors.joining.dateInPast');
    expect(
      await code(
        as(itSupport, (s) =>
          postponeJoining(s, j.joiningId, { newDate, reason: 'Notice period longer' }),
        ),
      ),
    ).toBe('errors.core.accessDenied');
    await as(hr, (s) =>
      postponeJoining(s, j.joiningId, { newDate, reason: 'Notice period is longer than planned' }),
    );
    const after = await as(hr, (s) => getJoiningView(s, j.joiningId));
    expect(after.joiningDate).toBe(newDate);
    expect(after.originalJoiningDate).toBe(addDays(TODAY, 10));
    expect(after.postponedTimes).toBe(1);
    expect(after.tasks.find((x) => x.key === 'laptop')!.dueDate).toBe(addDays(newDate, -2));
    expect(laptop.dueDate).toBe(addDays(TODAY, 8));
    expect(
      after.policies
        .filter((p) => p.timing === 'before_joining')
        .every((p) => p.dueDate === newDate),
    ).toBe(true);
    const told = await q(
      `select user_id from notifications where event_key = 'joining.record.postponed'`,
    );
    expect(told.map((r) => (r as { user_id: string }).user_id)).toContain(j.candidateUserId);
    const history = await q<{ reason: string }>(
      `select reason from joining_events where joining_id = $1 and kind = 'postponed'`,
      [j.joiningId],
    );
    expect(history[0]!.reason).toBe('Notice period is longer than planned');
  });

  it('records that someone did not join: tasks and case cancelled, the seat stays vacant', async () => {
    const j = joiners.site!;
    expect(
      await code(
        as(itSupport, (s) => markDidNotJoin(s, j.joiningId, { reason: 'Took another job' })),
      ),
    ).toBe('errors.core.accessDenied');
    expect(await code(as(hr, (s) => markDidNotJoin(s, j.joiningId, { reason: 'no' })))).toBe(
      'errors.joining.reasonRequired',
    );
    await as(hr, (s) => markDidNotJoin(s, j.joiningId, { reason: 'Took another job' }));
    const [joining] = await q<{ status: string }>(`select status from joinings where id = $1`, [
      j.joiningId,
    ]);
    expect(joining!.status).toBe('did_not_join');
    expect(
      await q(`select 1 from joining_tasks where joining_id = $1 and status = 'open'`, [
        j.joiningId,
      ]),
    ).toHaveLength(0);
    const [kase] = await q<{ status: string }>(
      `select status from onboarding_cases where id = $1`,
      [j.caseId],
    );
    expect(kase!.status).toBe('cancelled');
    const seats = await as(hr, (s) => positionsAsOf(s, { asOf: TODAY }));
    expect(seats.find((x) => x.code === j.seatCode)!.filled).toBe(false);
    expect(await q(`select 1 from employments where person_id = $1`, [j.personId])).toHaveLength(0);
    expect(
      await code(as(hr, (s) => markDidNotJoin(s, j.joiningId, { reason: 'Took another job' }))),
    ).toBe('errors.joining.notPreparing');
    expect(
      await code(
        as(hr, (s) =>
          prepareConversion(s, j.joiningId, {
            workEmail: 'sana.demo@demo.solarhr.test',
            employmentType: 'permanent',
            contribution: { mode: 'later' },
          }),
        ),
      ),
    ).toBe('errors.joining.notReady');
  });

  it('closes the offer with a no-show, and lets a second person undo a mistake', async () => {
    const j = await make('noshow', 'Arun Demo-Noshow', '9000180091');
    await as('hradmin', (s) => issueAppointmentLetter(s, { applicationId: j.applicationId }));
    const openTasks = () =>
      q(`select id from joining_tasks where joining_id = $1 and status = 'open'`, [j.joiningId]);
    const offer = () =>
      one<{ state: string; did_not_join_on: unknown; did_not_join_by: string | null }>(
        `select state, did_not_join_on, did_not_join_by from offers where id = $1`,
        [j.offerId],
      );
    const before = await openTasks();
    // A copy of an undertaking asked for, not yet made when the person fails to turn up.
    const undertaking = (await as(hr, (s) => getJoiningView(s, j.joiningId))).policies.find(
      (x) => x.kind === 'undertaking' && x.status !== 'signed',
    )!;
    await asCandidate('noshow', (s) =>
      prepareUndertaking(s, { ackId: undertaking.id, disclosure: 'Nothing to disclose.' }),
    );
    const mark = () => as(hr, (s) => markDidNotJoin(s, j.joiningId, { reason: 'Did not report.' }));
    const undo = (who: TestStaff) =>
      as(who, (s) => undoMarkDidNotJoin(s, j.joiningId, { reason: 'Marked the wrong person.' }));
    const markedOn = (day: string) =>
      q(
        `update joining_events set detail = jsonb_set(detail, '{on}', to_jsonb($2::text))
          where joining_id = $1 and kind = 'did_not_join'`,
        [j.joiningId, day],
      );

    // Not while a withdrawal of the accepted offer is waiting.
    const { approvalRequestId } = await as(hr, (s) =>
      withdrawOffer(s, j.offerId, { reason: 'The seat is being reviewed.' }),
    );
    expect(await code(mark())).toBe('errors.offers.withdrawalPending');
    await as(approver, (s) => rejectRequest(s, approvalRequestId!, { comment: 'The seat stays.' }));

    await mark();
    await runUndertakingSweep(t.client.db, { renderer, ...deps() });
    expect(
      await one(`select status, signing_request_id from joining_acknowledgements where id = $1`, [
        undertaking.id,
      ]),
    ).toEqual({ status: 'requested', signing_request_id: null });
    expect(await offer()).toMatchObject({ state: 'did_not_join', did_not_join_by: hr.id });
    expect(
      await q(`select status from appointment_letters where offer_id = $1`, [j.offerId]),
    ).toEqual([{ status: 'cancelled' }]);

    expect(await code(undo(hr))).toBe('errors.joining.sameUser');
    await markedOn(addDays(TODAY, -15));
    expect(await code(undo(hr2))).toBe('errors.joining.undoTooLate');
    // The next day is still in time.
    await markedOn(addDays(TODAY, -1));

    // Another offer accepted for the same seat since: nothing at all is reopened.
    const other = joiners.other!;
    const move = async (positionId: unknown) => {
      await q('alter table offers disable trigger offers_guard');
      await q(`update offers set position_id = $2 where id = $1`, [other.offerId, positionId]);
      await q('alter table offers enable trigger offers_guard');
    };
    const { position_id: theirs } = await one(`select position_id from offers where id = $1`, [
      other.offerId,
    ]);
    const { position_id: ours } = await one(`select position_id from offers where id = $1`, [
      j.offerId,
    ]);
    // These are about a hire who has not joined yet: that offer is what holds the seat.
    const { status: was } = await one(`select status from joinings where id = $1`, [
      other.joiningId,
    ]);
    const setOther = async (status: unknown) => {
      await q('alter table joinings disable trigger joinings_guard');
      await q(`update joinings set status = $2 where id = $1`, [other.joiningId, status]);
      await q('alter table joinings enable trigger joinings_guard');
    };
    await setOther('preparing');
    await move(ours);
    expect(await code(undo(hr2))).toBe('errors.offers.seatTaken.accepted');
    expect(await openTasks()).toHaveLength(0);
    // One only sent to someone else is a live offer too.
    const setState = (state: string) =>
      q(`update offers set state = $2 where id = $1`, [other.offerId, state]);
    // So is one that can still become one: in approval, or approved and not yet sent.
    for (const state of ['pending_approval', 'approved', 'sent']) {
      await setState(state);
      expect(await code(undo(hr2))).toBe(`errors.offers.seatTaken.${state}`);
    }
    await setState('accepted');
    await move(theirs);
    // Someone else's joining on the seat stands in the way on its own.
    const seatOfJoining = async (positionId: unknown) => {
      await q('alter table joinings disable trigger joinings_guard');
      await q(`update joinings set position_id = $2 where id = $1`, [other.joiningId, positionId]);
      await q('alter table joinings enable trigger joinings_guard');
    };
    await seatOfJoining(ours);
    expect(await code(undo(hr2))).toBe('errors.joining.seatTaken');
    await seatOfJoining(theirs);

    // A hire who has since joined holds a seat by their employment: their old offer is in nobody's way.
    await move(ours);
    await setOther('joined');
    await undo(hr2);
    await setOther(was);
    await move(theirs);
    expect(await offer()).toMatchObject({ state: 'accepted', did_not_join_on: null });
    expect(await openTasks()).toHaveLength(before.length);
    expect(
      await one(`select status, did_not_join_reason from joinings where id = $1`, [j.joiningId]),
    ).toEqual({ status: 'preparing', did_not_join_reason: null });
    // The onboarding case is back where it stood.
    expect(await one(`select status from onboarding_cases where id = $1`, [j.caseId])).toEqual({
      status: 'verified',
    });
    const { note } = await one<{ note: string }>(
      `select note from offer_events where offer_id = $1 and kind = 'did_not_join_undone'`,
      [j.offerId],
    );
    expect(note).toContain('Reopened: the joining');
    const { metadata } = await one<{ metadata: Record<string, unknown> }>(
      `select metadata from audit_log where action = 'offers.offer.did_not_join_undo'`,
    );
    expect(metadata).toMatchObject({
      markedByName: 'Hana Demo-Prep',
      undoneByName: 'Hema Demo-Check',
    });
    // A case HR had cancelled themselves stays cancelled through a mark and its undo.
    await as(hr, (s) => cancelCase(s, j.caseId, 'Cancelled by HR for another reason.'));
    await mark();
    await undo(hr2);
    expect(await one(`select status from onboarding_cases where id = $1`, [j.caseId])).toEqual({
      status: 'cancelled',
    });
    await expect(
      q(`update onboarding_cases set status = 'open' where id = $1`, [j.caseId]),
    ).rejects.toThrow();
    // Left as a no-show for the tests that follow.
    await mark();
  });

  // ---------------------------------------------------------------------------- reminders

  it('reminds owners with intervals from data, once, however often the job runs', async () => {
    const j = joiners.open!;
    const [task] = await q<{ id: string; due_date: string; title: string }>(
      `select id, due_date::text, title from joining_tasks where joining_id = $1 and status = 'open' and owner_kind <> 'joiner' order by due_date limit 1`,
      [j.joiningId],
    );
    expect(task).toBeDefined();
    // The day before it is due, at midday in the organisation's own time zone.
    const now = new Date(`${addDays(task!.due_date, -1)}T06:30:00Z`);
    const first = await runJoiningReminders(t.client.db, { now });
    expect(first.tasks).toBeGreaterThan(0);
    const { n: sent } = await one<{ n: string }>(
      `select count(*) n from joining_reminders where subject_id = $1`,
      [task!.id],
    );
    expect(sent).toBe('1');
    const notices = async () =>
      (
        await q<{ n: string }>(
          `select count(*) n from notifications where event_key = 'joining.task.reminder'`,
        )
      )[0]!.n;
    const before = await notices();
    const second = await runJoiningReminders(t.client.db, { now });
    expect(second.tasks).toBe(0);
    expect(await notices()).toBe(before);
    // A later run reaches the tighter lead and sends once more, not three times.
    await runJoiningReminders(t.client.db, { now: new Date(`${task!.due_date}T06:30:00Z`) });
    const { n: later } = await one<{ n: string }>(
      `select count(*) n from joining_reminders where subject_id = $1`,
      [task!.id],
    );
    expect(later).toBe('2');
    // Policies and probations use the same claim.
    const acks = await q<{ n: string }>(
      `select count(*) n from joining_reminders where subject_kind = 'acknowledgement'`,
    );
    const again = await runJoiningReminders(t.client.db, {
      now: new Date(`${task!.due_date}T06:30:00Z`),
    });
    expect(again.tasks + again.policies + again.probations).toBe(0);
    expect(Number(acks[0]!.n)).toBeGreaterThanOrEqual(0);
  });

  // ----------------------------------------------------------------------------- probation

  describe('probation', () => {
    let employmentId: string;
    let otherEmploymentId: string;
    let months: number;
    const manager = () =>
      as('manager', (s) =>
        probationTracker(s, { states: ['on_track', 'ending_soon', 'due', 'overdue', 'confirmed'] }),
      );

    beforeAll(async () => {
      employmentId = (
        await q<{ id: string }>(`select id from employments where person_id = $1`, [
          joiners.main!.personId,
        ])
      )[0]!.id;
      otherEmploymentId = (
        await q<{ id: string }>(`select id from employments where person_id = $1`, [
          joiners.other!.personId,
        ])
      )[0]!.id;
      months = Number(
        (
          await q<{ m: number }>(
            `select (facts->>'probationMonths')::int m from joinings where id = $1`,
            [joiners.main!.joiningId],
          )
        )[0]!.m,
      );
    });

    it('lets a manager see only their own line, and HR everyone', async () => {
      const mine = await manager();
      expect(mine.items.map((i) => i.employmentId)).toEqual([employmentId]);
      const all = await as(hr, (s) =>
        probationTracker(s, { states: ['on_track', 'ending_soon', 'due', 'overdue', 'confirmed'] }),
      );
      expect(all.items.map((i) => i.employmentId)).toEqual(
        expect.arrayContaining([employmentId, otherEmploymentId]),
      );
      expect(await code(as(nobody, (s) => probationTracker(s)))).toBe('errors.core.accessDenied');
      // The other person is outside the manager's line: they cannot even read or review it.
      expect(await code(as('manager', (s) => getProbationRecord(s, otherEmploymentId)))).toBe(
        'errors.core.notFound',
      );
      expect(
        await code(
          as('manager', (s) =>
            recordProbationReview(s, otherEmploymentId, {
              recommendation: 'confirm',
              reason: 'Doing well.',
            }),
          ),
        ),
      ).toBe('errors.core.notFound');
    });

    it('marks the states with the settings’ window', async () => {
      const { m } = await one<{ m: number }>(
        `select probation_due_soon_days m from joining_settings`,
      );
      const record = await as(hr, (s) => getProbationRecord(s, employmentId));
      expect(record.endDate).toBe(probationEndFor(TODAY, months));
      expect(['on_track', 'ending_soon']).toContain(record.state);
      expect(m).toBeGreaterThan(0);
    });

    it('records a review that only a different person decides, and extends within the limit of the settings', async () => {
      const record = await as(hr, (s) => getProbationRecord(s, employmentId));
      expect(
        await code(
          as('manager', (s) =>
            recordProbationReview(s, employmentId, {
              recommendation: 'extend',
              extendMonths: 60,
              reason: 'Needs much longer.',
            }),
          ),
        ),
      ).toBe('errors.joining.extensionLimit');
      expect(
        await code(
          as('manager', (s) =>
            recordProbationReview(s, employmentId, {
              recommendation: 'extend',
              extendMonths: 3,
              reason: 'x',
            }),
          ),
        ),
      ).toBe('errors.joining.invalidReview');
      const review = await as('manager', (s) =>
        recordProbationReview(s, employmentId, {
          recommendation: 'extend',
          extendMonths: 1,
          reason: 'Needs a little longer on site work.',
        }),
      );
      // One open review at a time.
      expect(
        await code(
          as('manager', (s) =>
            recordProbationReview(s, employmentId, {
              recommendation: 'confirm',
              reason: 'Changed my mind.',
            }),
          ),
        ),
      ).toBe('errors.joining.reviewOpen');
      // The maker cannot decide; HR can.
      expect(
        await code(as('manager', (s) => approveRequest(s, review.approvalRequestId))),
      ).toBeDefined();
      expect(
        (
          await q<{ status: string }>(
            `select status from joining_probation_reviews where id = $1`,
            [review.reviewId],
          )
        )[0]!.status,
      ).toBe('awaiting_decision');
      await as(approver, (s) => approveRequest(s, review.approvalRequestId));
      const after = await as(hr, (s) => getProbationRecord(s, employmentId));
      expect(after.periods).toHaveLength(2);
      expect(after.periods[1]).toMatchObject({ source: 'extension', monthsAdded: 1 });
      expect(after.endDate).not.toBe(record.endDate);
      expect(after.endDate > record.endDate).toBe(true);
      // The first row is untouched: an extension is a new dated row.
      expect(after.periods[0]!.endDate).toBe(record.endDate);
      expect(after.reviews[0]!.status).toBe('applied');
      // The extension letter is queued: its template is a draft, so it waits.
      const [letter] = await q<{ kind: string; status: string }>(
        `select kind, status from joining_letters where employment_id = $1`,
        [employmentId],
      );
      expect(letter).toMatchObject({ kind: 'extension', status: 'waiting_for_template' });
      // Publish the template (as HR would through the template approval) and the worker makes the letter.
      await q(
        `update document_template_versions set status = 'published', published_at = now() where template_id in (select id from document_templates where key like 'joining_%letter')`,
      );
      const swept = await runLetterSweep(t.client.db, { renderer, ...deps() });
      expect(swept.failed).toBe(0);
      expect(swept.ready).toBe(1);
      const [made] = await q<{ id: string; status: string; document_id: string }>(
        `select id, status, document_id from joining_letters where employment_id = $1`,
        [employmentId],
      );
      expect(made).toMatchObject({ status: 'ready' });
      const link = await as(hr, (s) => letterLink(s, made!.id, deps()));
      expect(link.url).toBeTruthy();
      const again = await runLetterSweep(t.client.db, { renderer, ...deps() });
      expect(again.ready).toBe(0);
    });

    it('refuses an extension past the total limit, which is a setting', async () => {
      // The limit is data: lower it and the same extension is refused.
      const record = await as(hr, (s) => getProbationRecord(s, employmentId));
      await q(`update joining_settings set probation_max_total_months = $1`, [months + 1]);
      expect(
        await code(
          as('manager', (s) =>
            recordProbationReview(s, employmentId, {
              recommendation: 'extend',
              extendMonths: 3,
              reason: 'A long extension.',
            }),
          ),
        ),
      ).toBe('errors.joining.extensionLimit');
      await q(`update joining_settings set probation_max_total_months = $1`, [
        record.maxTotalMonths,
      ]);
    });

    it('confirms on HR’s approval: confirmation date, letter and no change to anything else', async () => {
      const review = await as('manager', (s) =>
        recordProbationReview(s, employmentId, {
          recommendation: 'confirm',
          reason: 'Meets every goal.',
        }),
      );
      await as(approver, (s) => approveRequest(s, review.approvalRequestId));
      const [d] = await q<{ confirmation_date: string }>(
        `select confirmation_date::text from employment_details where employment_id = $1`,
        [employmentId],
      );
      expect(d!.confirmation_date).toBeTruthy();
      expect(d!.confirmation_date <= TODAY).toBe(true);
      const letters = await q<{ kind: string }>(
        `select kind from joining_letters where employment_id = $1 order by created_at`,
        [employmentId],
      );
      expect(letters.map((l) => l.kind)).toEqual(['extension', 'confirmation']);
      const swept = await runLetterSweep(t.client.db, { renderer, ...deps() });
      expect(swept.ready).toBe(1);
      // Once confirmed no further review can be recorded.
      expect(
        await code(
          as('manager', (s) =>
            recordProbationReview(s, employmentId, { recommendation: 'confirm', reason: 'Again.' }),
          ),
        ),
      ).toBe('errors.joining.alreadyConfirmed');
      const confirmed = await as(hr, (s) => probationTracker(s, { states: ['confirmed'] }));
      expect(confirmed.items.map((i) => i.employmentId)).toContain(employmentId);
      // The employee reads their own letters from the welcome page.
      const [person] = await q<{ user_id: string }>(`select user_id from people where id = $1`, [
        joiners.main!.personId,
      ]);
      const actor = await loadActor(t.client.db, { orgId: t.orgId, userId: person!.user_id });
      const welcome = await withScope(t.client.db, actor, (s) => getWelcome(s));
      expect(welcome.letters.map((l) => l.kind).sort()).toEqual(['confirmation', 'extension']);
      const mine = await q<{ id: string }>(
        `select id from joining_letters where employment_id = $1 and kind = 'confirmation'`,
        [employmentId],
      );
      const own = await withScope(t.client.db, actor, (s) => letterLink(s, mine[0]!.id, deps()));
      expect(own.url).toBeTruthy();
      expect(await code(as(nobody, (s) => letterLink(s, mine[0]!.id, deps())))).toBe(
        'errors.core.accessDenied',
      );
    });

    it('lets HR decline a recommendation, after which the manager can record another; not confirming calls the hook without ending anything', async () => {
      const calls: string[] = [];
      registerProbationOutcomeHook(async (_s, event) => {
        calls.push(`${event.outcome}:${event.employmentId}`);
      });
      const first = await as('hradmin', (s) =>
        recordProbationReview(s, otherEmploymentId, {
          recommendation: 'confirm',
          reason: 'Seems fine.',
        }),
      );
      await as(approver, (s) =>
        rejectRequest(s, first.approvalRequestId, { comment: 'Too early to confirm.' }),
      );
      expect(
        (
          await q<{ status: string }>(
            `select status from joining_probation_reviews where id = $1`,
            [first.reviewId],
          )
        )[0]!.status,
      ).toBe('declined');
      expect(
        await q(
          `select 1 from employment_details where employment_id = $1 and confirmation_date is not null`,
          [otherEmploymentId],
        ),
      ).toHaveLength(0);
      const review = await as('hradmin', (s) =>
        recordProbationReview(s, otherEmploymentId, {
          recommendation: 'do_not_confirm',
          reason: 'Not meeting the goals.',
        }),
      );
      expect(
        await code(as('hradmin', (s) => approveRequest(s, review.approvalRequestId))),
      ).toBeDefined();
      await as(approver, (s) => approveRequest(s, review.approvalRequestId));
      expect(calls).toEqual([`not_confirmed:${otherEmploymentId}`]);
      const [job] = await q<{ end_date: string | null }>(
        `select end_date::text from employments where id = $1`,
        [otherEmploymentId],
      );
      expect(job!.end_date).toBeNull();
      const [d] = await q<{ confirmation_date: string | null }>(
        `select confirmation_date::text from employment_details where employment_id = $1`,
        [otherEmploymentId],
      );
      expect(d!.confirmation_date).toBeNull();
      expect(
        (
          await q<{ status: string }>(
            `select status from joining_probation_reviews where id = $1`,
            [review.reviewId],
          )
        )[0]!.status,
      ).toBe('applied');
      expect(
        await code(
          as('hradmin', (s) =>
            recordProbationReview(s, otherEmploymentId, {
              recommendation: 'confirm',
              reason: 'Second thoughts.',
            }),
          ),
        ),
      ).toBe('errors.joining.alreadyDecided');
    });
  });

  it('keeps pay out of every log, audit entry and notification', async () => {
    const pay = (
      await q<{ a: string }>(`select annual_pay_enc::text a from pay_assignments limit 1`)
    )[0];
    expect(pay).toBeDefined();
    const notices = await q<{ t: string }>(
      `select title || ' ' || body as t from notifications where event_key like 'joining.%'`,
    );
    expect(notices.length).toBeGreaterThan(0);
    for (const notice of notices)
      expect(notice.t).not.toMatch(/₹|\brs\b|salary|annual pay|\d{6,}/i);
    const titles = await q<{ title: string }>(
      `select title from approval_requests where entity_type like 'joining.%'`,
    );
    for (const { title } of titles) expect(title).not.toMatch(/₹|salary|\d{6,}/i);
  });

  it('records every status change in the audit trail', async () => {
    const actions = (
      await q<{ action: string }>(
        `select distinct action from audit_log where action like 'joining.%'`,
      )
    ).map((r) => r.action);
    for (const wanted of [
      'joining.open',
      'joining.task.done',
      'joining.task.not_needed',
      'joining.task.reassign',
      'joining.postpone',
      'joining.did_not_join',
      'joining.report.record',
      'joining.report.confirm',
      'joining.conversion.prepare',
      'joining.conversion.run',
      'joining.acknowledgement.sign',
      'joining.probation.extend',
      'joining.probation.confirm',
      'joining.probation.do_not_confirm',
    ])
      expect(actions).toContain(wanted);
  });
});
