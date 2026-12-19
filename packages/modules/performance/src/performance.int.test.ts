import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  auditLog,
  grades,
  notifications,
  people,
  performanceCalibrations,
  performanceGoalCheckins,
  performanceReviewInputs,
  performanceReviews,
  positionVersions,
  type PerformanceReviewRow,
} from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  addEmployeeLogin,
  createTeamFixture,
  grantRole,
  seedPerformanceForTest,
  type TeamFixture,
} from './testing';
import {
  GOAL_CHANGE_ENTITY,
  acknowledgeReview,
  addNote,
  addPerson,
  adjustRating,
  alignmentTree,
  amendReview,
  calibrationView,
  checkIn,
  closeCycle,
  createCycle,
  createGoal,
  createOneOnOne,
  decidePeer,
  excludePerson,
  includePerson,
  feedbackAbout,
  getGoal,
  getReview,
  giveFeedback,
  listGoals,
  listOneOnOnes,
  myReview,
  nominatePeer,
  openCycle,
  peerRequests,
  performanceWork,
  populationDrift,
  previewPopulation,
  releaseCycle,
  runPerformanceReminders,
  saveManagerReview,
  savePeerFeedback,
  saveSelfReview,
  saveTemplate,
  setPerformanceClockOverride,
  setReviewManager,
  startCalibration,
  teamReviews,
  updateGoal,
  DEFAULT_QUESTIONS,
  DEFAULT_RATING_SCALE,
  type ReviewView,
} from './index';

/*
 * One review cycle for one team of invented people, told end to end: goals aligned to a department
 * goal and checked in on, a change after the lock date that waits for the manager, the cycle set up
 * and opened (a joiner after the cut-off added by hand, a leaver-like person excluded), self review,
 * peers nominated and approved, the manager's review, calibration, release and acknowledgement. Who
 * sees what is asserted at the stage before release and after it for every kind of viewer. Every
 * date is fixed and the clock pinned, so the tests pass at any hour.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:30') => new Date(`${date}T${hhmm}:00+05:30`);
let clock = at('2026-11-01');
const pin = (date: string) => {
  clock = at(date);
};

const CUTOFF = '2026-09-30';
const LOCK = '2026-12-31';

describe.skipIf(!gate.available)('performance (database)', () => {
  let t: SeededTestDatabase;
  let team: TeamFixture;
  let hr: Actor;
  let hrExec: Actor;
  let director: Actor;
  let head: Actor;
  let lead: Actor;
  let asha: Actor;
  let bala: Actor;
  let chetan: Actor;
  let dev: Actor;
  let unrelated: Actor;
  let cycleId = '';
  let companyGoal = '';
  let departmentGoal = '';
  let ashaGoal = '';
  let balaGoal = '';
  const reviews = new Map<string, string>();
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const rejection = async (promise: PromiseLike<unknown>) => {
    try {
      await promise;
      return null;
    } catch (error) {
      return error as { code?: string; message: string };
    }
  };
  const refusedByDatabase = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };
  const reviewOf = (key: keyof TeamFixture['persons']) => reviews.get(key)!;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPerformanceForTest(t);
    setPerformanceClockOverride(() => clock);
    team = await createTeamFixture(db(), t.orgId, { prefix: 'PERF', joinerStart: '2026-10-12' });
    const login = (key: keyof TeamFixture['persons'], roleKey: string) =>
      addEmployeeLogin(t, { name: team.names[key], personId: team.persons[key], roleKey });
    director = await login('director', 'director');
    head = await login('head', 'hiring_manager');
    lead = await login('lead', 'hiring_manager');
    asha = await login('asha', 'employee');
    bala = await login('bala', 'employee');
    chetan = await login('chetan', 'employee');
    dev = await login('dev', 'employee');
    // A manager of another branch: never the cut-off manager of anyone here, and not in their line.
    unrelated = await t.actor('manager');
    hr = await t.actor('hradmin');
    // The seeded executive holds the role for one legal entity only; the team has its own.
    await grantRole(t, 'hrexec', 'hr_executive');
    hrExec = await t.actor('hrexec');
  }, 300_000);

  afterAll(async () => {
    setPerformanceClockOverride(null);
    await t?.drop();
  });

  describe('goals', () => {
    it('company and department goals are the organisation’s; an employee cannot set them', async () => {
      const denied = await rejection(
        as(asha, (s) =>
          createGoal(s, {
            level: 'company',
            title: 'Take over the world',
            unit: 'count',
            startValue: 0n,
            targetValue: 10n,
            weight: 10,
            dueDate: '2027-03-31',
          }),
        ),
      );
      expect(denied?.code).toBe('errors.core.accessDenied');
      const company = await as(hr, (s) =>
        createGoal(s, {
          level: 'company',
          title: 'Commission the test portfolio',
          unit: 'count',
          startValue: 0n,
          targetValue: 100n,
          weight: 30,
          dueDate: '2027-03-31',
        }),
      );
      companyGoal = company.id;
      const department = await as(hr, (s) =>
        createGoal(s, {
          level: 'department',
          title: 'Deliver the operations plan',
          departmentId: team.departmentId,
          parentGoalId: companyGoal,
          unit: 'percent',
          startValue: 0n,
          targetValue: 100n,
          weight: 40,
          dueDate: '2027-03-31',
        }),
      );
      departmentGoal = department.id;
      expect(department.parentTitle).toBe('Commission the test portfolio');
    });

    it('the cycle exists first so goals can belong to it', async () => {
      pin('2026-11-01');
      const cycle = await as(hr, (s) =>
        createCycle(s, {
          name: 'FY 2026-27 annual review',
          periodStart: '2026-04-01',
          periodEnd: '2027-03-31',
          cutoffDate: CUTOFF,
          goalLockDate: LOCK,
          selfDueOn: '2027-04-10',
          peerDueOn: '2027-04-17',
          managerDueOn: '2027-04-24',
          calibrationDueOn: '2027-05-01',
          plannedReleaseOn: '2027-05-08',
          reminderDays: 3,
          populationFilter: { departmentIds: [], gradeIds: [], legalEntityIds: [team.entityId] },
        }),
      );
      cycleId = cycle.id;
      expect(cycle.status).toBe('draft');
      expect(cycle.templates).toHaveLength(1);
      const denied = await rejection(
        as(asha, (s) =>
          createCycle(s, {
            name: 'Sneaky cycle',
            periodStart: '2026-04-01',
            periodEnd: '2027-03-31',
            cutoffDate: CUTOFF,
            goalLockDate: LOCK,
            selfDueOn: '2027-04-10',
            peerDueOn: '2027-04-17',
            managerDueOn: '2027-04-24',
            calibrationDueOn: '2027-05-01',
            plannedReleaseOn: '2027-05-08',
            reminderDays: 3,
          }),
        ),
      );
      expect(denied?.code).toBe('errors.core.accessDenied');
    });

    it('a person sets goals aligned upwards, weights stay within 100, check-ins move progress', async () => {
      const input = {
        level: 'individual' as const,
        title: 'Finish 12 rooftop commissionings',
        parentGoalId: departmentGoal,
        cycleId,
        unit: 'count' as const,
        startValue: 0n,
        targetValue: 12n,
        weight: 60,
        dueDate: '2027-03-31',
      };
      const goal = await as(asha, (s) => createGoal(s, input));
      ashaGoal = goal.id;
      expect(goal.mine).toBe(true);
      expect(goal.departmentId).toBe(team.departmentId);
      const over = await rejection(
        as(asha, (s) => createGoal(s, { ...input, title: 'One goal too many', weight: 50 })),
      );
      expect(over?.code).toBe('errors.performance.goalWeightOver');
      const wrongParent = await rejection(
        as(asha, (s) =>
          createGoal(s, {
            ...input,
            title: 'Aligned to herself',
            weight: 10,
            parentGoalId: ashaGoal,
          }),
        ),
      );
      expect(wrongParent?.code).toBe('errors.performance.goalParent');
      const balaOwn = await as(bala, (s) =>
        createGoal(s, { ...input, title: 'Train two technicians', weight: 50, targetValue: 2n }),
      );
      balaGoal = balaOwn.id;

      pin('2026-11-20');
      const after = await as(asha, (s) =>
        checkIn(s, ashaGoal, { value: 3n, confidence: 'on_track', note: 'Three done' }),
      );
      expect(after.progressPct).toBe(25);
      expect(after.lastCheckinOn).toBe('2026-11-20');
      const again = await as(asha, (s) =>
        checkIn(s, ashaGoal, { value: 6n, confidence: 'at_risk' }),
      );
      expect(again.progressPct).toBe(50);
      expect(again.confidence).toBe('at_risk');
      // A check-in is never edited or deleted, not even by the application's own database role.
      const edit = await refusedByDatabase(
        as(asha, (s) => s.tx.update(performanceGoalCheckins).set({ note: 'rewritten' })),
      );
      expect(edit).toMatch(/permission denied/i);
    });

    it('who reads which goals: own, the line, and no one else’s', async () => {
      const ashaMine = await as(asha, (s) => listGoals(s, { view: 'mine' }));
      expect(ashaMine.map((g) => g.id)).toEqual([ashaGoal]);
      // The employee's team view is empty: their scope is themself.
      expect(await as(bala, (s) => listGoals(s, { view: 'team' }))).toEqual([]);
      const leadTeam = await as(lead, (s) => listGoals(s, { view: 'team' }));
      expect(leadTeam.map((g) => g.id).sort()).toEqual([ashaGoal, balaGoal].sort());
      // Company goals are visible to every staff member.
      const company = await as(dev, (s) => listGoals(s, { view: 'company' }));
      expect(company.map((g) => g.id)).toEqual(
        expect.arrayContaining([companyGoal, departmentGoal]),
      );
      const tree = await as(asha, (s) => alignmentTree(s, {}));
      const flat = JSON.stringify(tree);
      expect(flat).toContain(ashaGoal);
      expect(flat).not.toContain(balaGoal);
      const hrTree = JSON.stringify(await as(hr, (s) => alignmentTree(s, {})));
      expect(hrTree).toContain(balaGoal);
      const root = (await as(hr, (s) => alignmentTree(s, {}))).find(
        (n) => n.goal.id === companyGoal,
      )!;
      expect(root.children[0]?.goal.id).toBe(departmentGoal);
      expect(root.children[0]?.children.map((c) => c.goal.id)).toEqual(
        expect.arrayContaining([ashaGoal, balaGoal]),
      );
    });

    it('after the lock date a change waits for the manager and leaves a trail', async () => {
      pin('2027-01-10');
      const outcome = await as(asha, (s) =>
        updateGoal(s, ashaGoal, { weight: 40 }, 'Scope moved to another goal'),
      );
      expect(outcome.applied).toBe(false);
      expect((await as(asha, (s) => listGoals(s, { view: 'mine' })))[0]!.weight).toBe(60);
      const noReason = await rejection(
        as(asha, (s) => updateGoal(s, ashaGoal, { weight: 30 }, null)),
      );
      expect(noReason?.code).toBe('errors.performance.changeReason');

      const [request] = await db()
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.entityType, GOAL_CHANGE_ENTITY),
            eq(approvalRequests.entityId, outcome.changeId!),
          ),
        );
      expect(request).toBeDefined();
      // The person who asked cannot agree to it.
      expect(
        await rejection(
          as(asha, (s) => approveRequest(s, request!.id, { comment: null }, { now: clock })),
        ),
      ).not.toBeNull();
      await as(lead, (s) => approveRequest(s, request!.id, { comment: null }, { now: clock }));
      expect((await as(asha, (s) => listGoals(s, { view: 'mine' })))[0]!.weight).toBe(40);
      const audits = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, outcome.changeId!));
      expect(audits.map((a) => a.action)).toEqual(
        expect.arrayContaining([
          'performance.goal.change_requested',
          'performance.goal_change.approved',
        ]),
      );

      // A manager changing a report's goal is the agreement itself, and is recorded as such.
      const direct = await as(lead, (s) =>
        updateGoal(s, balaGoal, { title: 'Train three technicians', targetValue: 3n }, 'Team grew'),
      );
      expect(direct.applied).toBe(true);
      expect(direct.changeId).not.toBeNull();
      const bad = await rejection(
        as(bala, (s) =>
          createGoal(s, {
            level: 'individual',
            title: 'A late extra goal',
            cycleId,
            unit: 'count',
            startValue: 0n,
            targetValue: 5n,
            weight: 5,
            dueDate: '2027-03-31',
          }),
        ),
      );
      expect(bad?.code).toBe('errors.performance.goalLocked');
      pin('2026-11-15');
    });

    it('further up the line reads a goal and writes nothing, before the lock date or after', async () => {
      const writes: ((s: ScopedSession) => Promise<unknown>)[] = [
        (s) =>
          createGoal(s, {
            level: 'individual',
            ownerPersonId: team.persons.bala,
            title: 'Set from two levels up',
            cycleId,
            unit: 'count',
            startValue: 0n,
            targetValue: 1n,
            weight: 1,
            dueDate: '2027-03-31',
            reason: 'Asked from two levels up',
          }),
        (s) => updateGoal(s, balaGoal, { title: 'Renamed from above' }, 'Asked from two levels up'),
        (s) => checkIn(s, balaGoal, { value: 1n, confidence: 'on_track' }),
      ];
      for (const date of ['2026-11-20', '2027-01-12']) {
        pin(date);
        const seen = await as(head, (s) => listGoals(s, { view: 'team' }));
        expect(seen.find((g) => g.id === balaGoal)).toMatchObject({ canManage: false });
        for (const write of writes)
          expect((await rejection(as(head, write)))?.code).toBe('errors.performance.notGoalWriter');
      }
      const direct = await as(lead, (s) => listGoals(s, { view: 'team' }));
      expect(direct.find((g) => g.id === balaGoal)).toMatchObject({ canManage: true });
      pin('2026-11-15');
    });

    it('a goal the manager or HR adds after the lock date needs a reason, is told to the person and marked', async () => {
      pin('2027-01-15');
      const late = {
        level: 'individual' as const,
        ownerPersonId: team.persons.bala,
        cycleId,
        unit: 'count' as const,
        startValue: 0n,
        targetValue: 2n,
        weight: 5,
        dueDate: '2027-03-31',
      };
      for (const writer of [lead, hr]) {
        const bare = await rejection(
          as(writer, (s) => createGoal(s, { ...late, title: 'No reason given' })),
        );
        expect(bare?.code).toBe('errors.performance.additionReason');
      }
      const reason = 'The new site was won after the lock date';
      const added = await as(lead, (s) =>
        createGoal(s, { ...late, title: 'Cover the new site', reason }),
      );
      expect(added.addedAfterLock).toBe(true);
      const mine = await as(bala, (s) => listGoals(s, { view: 'mine' }));
      expect(mine.find((g) => g.id === added.id)?.addedAfterLock).toBe(true);
      expect(mine.find((g) => g.id === balaGoal)?.addedAfterLock).toBe(false);
      const detail = await as(bala, (s) => getGoal(s, added.id));
      expect(detail.changes).toMatchObject([{ added: true, status: 'approved', reason }]);

      const told = (event: string) =>
        db()
          .select()
          .from(notifications)
          .where(and(eq(notifications.eventKey, event), eq(notifications.userId, bala.userId!)));
      expect(await told('performance.goal.added_after_lock')).toHaveLength(1);
      const [entry] = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityId, detail.changes[0]!.id));
      expect(entry?.action).toBe('performance.goal.add_after_lock');
      expect(entry?.metadata).toMatchObject({ reason });

      // HR's change applies at once too, with its reason, and the person is told.
      const fromHr = await as(hr, (s) =>
        updateGoal(s, added.id, { targetValue: 3n }, 'Target corrected by HR'),
      );
      expect(fromHr.applied).toBe(true);
      expect(await told('performance.goal.changed_after_lock')).not.toHaveLength(0);
      pin('2026-11-15');
    });
  });

  describe('the cycle is set up and opened', () => {
    it('keeps a template per grade and says who would be in', async () => {
      const [managerGrade] = await db()
        .select({ id: grades.id })
        .from(grades)
        .where(and(eq(grades.orgId, t.orgId), eq(grades.code, 'L3')));
      await as(hr, (s) =>
        saveTemplate(s, cycleId, {
          name: 'Managers',
          gradeIds: [managerGrade!.id],
          questions: DEFAULT_QUESTIONS,
          ratingScale: DEFAULT_RATING_SCALE,
          peersNamed: true,
          anonymousMin: 3,
          peersMin: 1,
          peersMax: 3,
        }),
      );
      const twice = await rejection(
        as(hr, (s) =>
          saveTemplate(s, cycleId, {
            name: 'Managers again',
            gradeIds: [managerGrade!.id],
            questions: DEFAULT_QUESTIONS,
            ratingScale: DEFAULT_RATING_SCALE,
            peersNamed: false,
            anonymousMin: 3,
            peersMin: 1,
            peersMax: 3,
          }),
        ),
      );
      expect(twice?.code).toBe('errors.performance.templateGradeTaken');
      const preview = await as(hr, (s) =>
        previewPopulation(s, {
          cutoffDate: CUTOFF,
          filter: { departmentIds: [], gradeIds: [], legalEntityIds: [team.entityId] },
          cycleId,
        }),
      );
      // Chetan joined on 12 October, after the cut-off.
      expect(preview.count).toBe(6);
      expect(preview.rows.map((r) => r.name)).not.toContain(team.names.chetan);
      expect(preview.withoutTemplate).toBe(0);
    });

    it('opens with the population and each manager as of the cut-off date, once', async () => {
      const opened = await as(hr, (s) => openCycle(s, cycleId));
      expect(opened.status).toBe('open');
      expect(opened.progress?.people).toBe(6);
      const rows = await db()
        .select()
        .from(performanceReviews)
        .where(eq(performanceReviews.cycleId, cycleId));
      for (const row of rows) {
        const key = (Object.keys(team.persons) as (keyof TeamFixture['persons'])[]).find(
          (k) => team.persons[k] === row.personId,
        )!;
        reviews.set(key, row.id);
      }
      const managerOf = (key: keyof TeamFixture['persons']) =>
        rows.find((r) => r.personId === team.persons[key])?.managerPersonId;
      expect(managerOf('asha')).toBe(team.persons.lead);
      expect(managerOf('lead')).toBe(team.persons.head);
      // A vacant seat in the line is passed over to the next filled one.
      expect(managerOf('dev')).toBe(team.persons.head);
      expect(managerOf('director')).toBeNull();
      expect(
        (await as(hr, (s) => openCycle(s, cycleId)).catch((e: { code: string }) => e)) as {
          code: string;
        },
      ).toMatchObject({
        code: 'errors.performance.cycleNotDraft',
      });
      const frozen = await rejection(
        as(hr, (s) =>
          saveTemplate(s, cycleId, {
            name: 'Late',
            gradeIds: [],
            questions: DEFAULT_QUESTIONS,
            ratingScale: DEFAULT_RATING_SCALE,
            peersNamed: false,
            anonymousMin: 3,
            peersMin: 1,
            peersMax: 3,
          }),
        ),
      );
      expect(frozen?.code).toBe('errors.performance.templateFrozen');
    });

    it('handles the joiner and the one left out explicitly, each with a reason', async () => {
      const drift = await as(hr, (s) => populationDrift(s, cycleId));
      expect(drift.joiners.map((j) => j.name)).toEqual([team.names.chetan]);
      const noReason = await rejection(
        as(hr, (s) => addPerson(s, cycleId, team.persons.chetan, 'ok')),
      );
      expect(noReason?.code).toBe('errors.performance.reason');
      await as(hr, (s) =>
        addPerson(s, cycleId, team.persons.chetan, 'Joined after the cut-off, in the team'),
      );
      const [added] = await db()
        .select()
        .from(performanceReviews)
        .where(
          and(
            eq(performanceReviews.cycleId, cycleId),
            eq(performanceReviews.personId, team.persons.chetan),
          ),
        );
      expect(added!.inclusion).toBe('added');
      expect(added!.managerPersonId).toBe(team.persons.lead);
      reviews.set('chetan', added!.id);
      expect(
        (
          await rejection(
            as(hr, (s) => addPerson(s, cycleId, team.persons.chetan, 'Again, for no reason')),
          )
        )?.code,
      ).toBe('errors.performance.alreadyInCycle');
      // The director has no manager to review them: HR takes them out, with the reason on record.
      await as(hr, (s) =>
        excludePerson(s, reviewOf('director'), 'Board member, reviewed outside this cycle'),
      );
      const [excluded] = await db()
        .select()
        .from(performanceReviews)
        .where(eq(performanceReviews.id, reviewOf('director')));
      expect(excluded).toMatchObject({ state: 'excluded' });
    });

    it('reminds only those who still owe a step, once a day', async () => {
      const day = at('2027-04-07');
      const first = await runPerformanceReminders(db(), { now: day });
      expect(first.sent).toBeGreaterThan(0);
      const rows = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.eventKey, 'performance.review.reminder'));
      expect(rows.length).toBe(first.sent);
      expect((await runPerformanceReminders(db(), { now: day })).sent).toBe(0);
    });
  });

  const answers = (extra: Record<string, string> = {}) => ({
    self_achievements: 'Finished the commissionings on time.',
    self_growth: 'Lead a site.',
    ...extra,
  });

  describe('self, peers and the manager', () => {
    it('the person drafts and submits their own review; nobody else can write it', async () => {
      pin('2027-03-20');
      const work = await as(asha, (s) => performanceWork(s));
      expect(work.selfReview?.dueOn).toBe('2027-04-10');
      const draft = await as(asha, (s) =>
        saveSelfReview(
          s,
          reviewOf('asha'),
          { answers: { self_achievements: 'Words not ready yet' } },
          false,
        ),
      );
      expect(draft.self?.status).toBe('draft');
      expect(draft.self?.answers.self_achievements).toBe('Words not ready yet');
      expect(draft.can.editSelf).toBe(true);
      // Until she submits, her line and HR learn that it is in progress and nothing of what it says.
      for (const reader of [lead, head, hr]) {
        const seen = await as(reader, (s) => getReview(s, reviewOf('asha')));
        expect(seen.self).toMatchObject({ status: 'draft', answers: {}, rating: null });
        expect(JSON.stringify(seen)).not.toContain('Words not ready yet');
      }
      const missing = await rejection(
        as(asha, (s) =>
          saveSelfReview(s, reviewOf('asha'), { answers: { self_growth: 'x' } }, true),
        ),
      );
      expect(missing?.code).toBe('errors.performance.answersMissing');
      const other = await rejection(
        as(bala, (s) => saveSelfReview(s, reviewOf('asha'), { answers: answers() }, true)),
      );
      expect(other?.code).toBe('errors.performance.reviewNotFound');
      const unknown = await rejection(
        as(asha, (s) => saveSelfReview(s, reviewOf('asha'), { answers: { nonsense: 'x' } }, false)),
      );
      expect(unknown?.code).toBe('errors.performance.unknownQuestion');
      const done = await as(asha, (s) =>
        saveSelfReview(s, reviewOf('asha'), { answers: answers() }, true),
      );
      expect(done.self?.status).toBe('submitted');
      expect(done.can.editSelf).toBe(false);
      expect(
        (
          await rejection(
            as(asha, (s) => saveSelfReview(s, reviewOf('asha'), { answers: answers() }, true)),
          )
        )?.code,
      ).toBe('errors.performance.alreadySubmitted');
      for (const [key, actor] of [
        ['bala', bala],
        ['chetan', chetan],
        ['dev', dev],
      ] as const) {
        await as(actor, (s) => saveSelfReview(s, reviewOf(key), { answers: answers() }, true));
      }
      expect((await as(asha, (s) => performanceWork(s))).selfReview).toBeNull();
    });

    it('peers are nominated by the person and approved by the manager; nobody nominates themself', async () => {
      const own = await rejection(
        as(asha, (s) => nominatePeer(s, reviewOf('asha'), team.persons.asha)),
      );
      expect(own?.code).toBe('errors.performance.ownPeer');
      await as(asha, (s) => nominatePeer(s, reviewOf('asha'), team.persons.bala));
      const withDev = await as(asha, (s) => nominatePeer(s, reviewOf('asha'), team.persons.dev));
      expect(withDev.nominations).toHaveLength(2);
      const toApprove = await as(lead, (s) => performanceWork(s));
      expect(toApprove.peersToApprove?.count).toBeGreaterThanOrEqual(2);

      const nominationOf = (key: 'bala' | 'dev') =>
        withDev.nominations.find((n) => n.peerPersonId === team.persons[key])!.id;
      // Neither the person nor a colleague decides it; the manager does.
      expect(
        (await rejection(as(asha, (s) => decidePeer(s, nominationOf('bala'), 'approved', null))))
          ?.code,
      ).toBe('errors.performance.ownReview');
      expect(
        (await rejection(as(bala, (s) => decidePeer(s, nominationOf('bala'), 'approved', null))))
          ?.code,
      ).toBe('errors.performance.nominationNotFound');
      // Someone above in the line reads the review and decides nothing in it.
      expect(
        (await rejection(as(head, (s) => decidePeer(s, nominationOf('bala'), 'approved', null))))
          ?.code,
      ).toBe('errors.performance.notTheManager');
      await as(lead, (s) => decidePeer(s, nominationOf('bala'), 'approved', null));
      const declineNoReason = await rejection(
        as(lead, (s) => decidePeer(s, nominationOf('dev'), 'declined', null)),
      );
      expect(declineNoReason?.code).toBe('errors.performance.reason');
      const after = await as(lead, (s) =>
        decidePeer(s, nominationOf('dev'), 'declined', 'Not worked together this year'),
      );
      expect(after.nominations.map((n) => n.status).sort()).toEqual(['approved', 'declined']);

      // The peer sees the request, and only what they need.
      const asked = await as(bala, (s) => peerRequests(s));
      expect(asked).toHaveLength(1);
      expect(asked[0]!.subjectName).toBe(team.names.asha);
      // The peer is told who and what to answer: nothing of the person's own review or rating.
      expect(JSON.stringify(asked)).not.toContain('Finished the commissionings');
      expect(JSON.stringify(asked)).not.toMatch(/managerRating|calibrat/);
      expect(await as(dev, (s) => peerRequests(s))).toEqual([]);
      await as(bala, (s) =>
        savePeerFeedback(
          s,
          asked[0]!.nominationId,
          { answers: { peer_strengths: 'Always calm on site.' } },
          true,
        ),
      );
      // The peer cannot read the review they gave feedback on.
      expect((await rejection(as(bala, (s) => getReview(s, reviewOf('asha')))))?.code).toBe(
        'errors.performance.reviewNotFound',
      );
      // Lead's own review has named peers (the Managers template): asha is asked for it.
      const leadReview = await as(lead, (s) =>
        nominatePeer(s, reviewOf('lead'), team.persons.asha),
      );
      await as(head, (s) => decidePeer(s, leadReview.nominations[0]!.id, 'approved', null));
      const [forLead] = await as(asha, (s) => peerRequests(s));
      expect(forLead!.subjectName).toBe(team.names.lead);
      await as(asha, (s) =>
        savePeerFeedback(
          s,
          forLead!.nominationId,
          { answers: { peer_strengths: 'Explains things well.' } },
          true,
        ),
      );
    });

    it('more peers answer: three for asha, one for chetan, two for dev', async () => {
      const ask = async (
        subject: Actor,
        key: keyof TeamFixture['persons'],
        peers: (keyof TeamFixture['persons'])[],
        manager: Actor,
      ) => {
        let view: ReviewView | null = null;
        for (const peer of peers)
          view = await as(subject, (s) => nominatePeer(s, reviewOf(key), team.persons[peer]));
        for (const n of view!.nominations)
          if (n.status === 'nominated')
            await as(manager, (s) => decidePeer(s, n.id, 'approved', null));
      };
      const answer = async (peer: Actor, subjectName: string, text: string) => {
        const request = (await as(peer, (s) => peerRequests(s))).find(
          (r) => r.subjectName === subjectName && r.status === 'todo',
        );
        await as(peer, (s) =>
          savePeerFeedback(s, request!.nominationId, { answers: { peer_strengths: text } }, true),
        );
      };
      // The manager of a review is not one of its peers, and nobody decides their own nomination.
      expect(
        (await rejection(as(asha, (s) => nominatePeer(s, reviewOf('asha'), team.persons.lead))))
          ?.code,
      ).toBe('errors.performance.managerAsPeer');
      const nominated = await as(asha, (s) => nominatePeer(s, reviewOf('asha'), team.persons.head));
      const headNomination = nominated.nominations.find(
        (n) => n.peerPersonId === team.persons.head,
      )!;
      await as(hr, (s) => setReviewManager(s, reviewOf('asha'), team.persons.head, 'Lata is away'));
      expect(
        (await rejection(as(head, (s) => decidePeer(s, headNomination.id, 'approved', null))))
          ?.code,
      ).toBe('errors.performance.ownNomination');
      await as(hr, (s) => setReviewManager(s, reviewOf('asha'), team.persons.lead, 'Lata is back'));
      await as(lead, (s) => decidePeer(s, headNomination.id, 'approved', null));
      await ask(asha, 'asha', ['chetan'], lead);
      await answer(chetan, team.names.asha, 'Reliable on site.');
      await answer(head, team.names.asha, 'Good with customers.');
      await ask(chetan, 'chetan', ['bala'], lead);
      await answer(bala, team.names.chetan, 'Learns fast.');
      await ask(dev, 'dev', ['bala', 'asha'], head);
      await answer(bala, team.names.dev, 'Careful with safety.');
      await answer(asha, team.names.dev, 'Shares what he knows.');
    });

    it('the manager writes the review of their report, and of nobody else or themself', async () => {
      pin('2027-04-20');
      const selfReview = await rejection(
        as(lead, (s) => saveManagerReview(s, reviewOf('lead'), { answers: {}, rating: 3 }, true)),
      );
      expect(selfReview?.code).toBe('errors.performance.ownReview');
      expect(
        (
          await rejection(
            as(asha, (s) =>
              saveManagerReview(s, reviewOf('asha'), { answers: {}, rating: 5 }, true),
            ),
          )
        )?.code,
      ).toBe('errors.performance.ownReview');
      expect(
        (
          await rejection(
            as(bala, (s) =>
              saveManagerReview(s, reviewOf('asha'), { answers: {}, rating: 5 }, true),
            ),
          )
        )?.code,
      ).toBe('errors.performance.reviewNotFound');
      // The manager's draft is the manager's alone too.
      await as(lead, (s) =>
        saveManagerReview(
          s,
          reviewOf('asha'),
          { answers: { manager_summary: 'Half a thought' }, rating: 2 },
          false,
        ),
      );
      for (const reader of [head, director, hr]) {
        const seen = await as(reader, (s) => getReview(s, reviewOf('asha')));
        expect(seen.manager).toMatchObject({ status: 'draft', answers: {}, rating: null });
        expect(JSON.stringify(seen)).not.toContain('Half a thought');
      }
      expect((await as(lead, (s) => getReview(s, reviewOf('asha')))).manager?.rating).toBe(2);
      // Nor does anyone above write it, however high: they cannot get in before the manager.
      for (const above of [head, director]) {
        const early = await rejection(
          as(above, (s) =>
            saveManagerReview(
              s,
              reviewOf('asha'),
              { answers: { manager_summary: 'First' }, rating: 1 },
              true,
            ),
          ),
        );
        expect(early?.code).toBe('errors.performance.notTheManager');
        expect((await as(above, (s) => getReview(s, reviewOf('asha')))).can.writeManager).toBe(
          false,
        );
      }
      const noScale = await rejection(
        as(lead, (s) => saveManagerReview(s, reviewOf('asha'), { answers: {}, rating: 9 }, true)),
      );
      expect(noScale?.code).toBe('errors.performance.ratingNotInScale');
      const missing = await rejection(
        as(lead, (s) =>
          saveManagerReview(
            s,
            reviewOf('asha'),
            { answers: { manager_summary: 'Strong year.' } },
            true,
          ),
        ),
      );
      expect(missing?.code).toBe('errors.performance.answersMissing');

      const rate = (actor: Actor, key: keyof TeamFixture['persons'], rating: number) =>
        as(actor, (s) =>
          saveManagerReview(
            s,
            reviewOf(key),
            { answers: { manager_summary: `Year of ${key}.` }, rating },
            true,
          ),
        );
      // HR names another manager while the review is a draft: the new one takes it over, and there is
      // still one manager input.
      await as(head, (s) =>
        saveManagerReview(
          s,
          reviewOf('dev'),
          { answers: { manager_summary: 'Begun by the first' }, rating: 2 },
          false,
        ),
      );
      await as(hr, (s) =>
        setReviewManager(s, reviewOf('dev'), team.persons.director, 'The manager is away'),
      );
      await as(director, (s) =>
        saveManagerReview(
          s,
          reviewOf('dev'),
          { answers: { manager_summary: 'Taken over' } },
          false,
        ),
      );
      await as(hr, (s) =>
        setReviewManager(s, reviewOf('dev'), team.persons.head, 'The manager is back'),
      );
      const managerInputs = await db()
        .select()
        .from(performanceReviewInputs)
        .where(
          and(
            eq(performanceReviewInputs.reviewId, reviewOf('dev')),
            eq(performanceReviewInputs.kind, 'manager'),
          ),
        );
      expect(managerInputs).toHaveLength(1);
      await rate(lead, 'asha', 4);
      await rate(lead, 'bala', 3);
      await rate(lead, 'chetan', 5);
      await rate(head, 'dev', 3);
      await rate(head, 'lead', 4);
      // Once a manager's review is in, it is not handed to someone else.
      expect(
        (
          await rejection(
            as(hr, (s) =>
              setReviewManager(s, reviewOf('asha'), team.persons.head, 'Too late for this'),
            ),
          )
        )?.code,
      ).toBe('errors.performance.alreadySubmitted');
      // Nobody in HR changes their own review: here the director, excluded above, is also HR.
      const hrDirector = await addEmployeeLogin(t, {
        name: team.names.director,
        personId: team.persons.director,
        roleKey: 'hr_admin',
      });
      try {
        expect(
          (
            await rejection(
              as(hrDirector, (s) => includePerson(s, reviewOf('director'), 'Back in, my own')),
            )
          )?.code,
        ).toBe('errors.performance.ownReview');
      } finally {
        await db()
          .update(people)
          .set({ userId: director.userId })
          .where(eq(people.id, team.persons.director));
      }
      await rate(director, 'head', 3);
      const list = await as(lead, (s) => teamReviews(s));
      expect(list.rows.map((r) => r.name).sort()).toEqual(
        [team.names.asha, team.names.bala, team.names.chetan].sort(),
      );
      expect(list.rows.every((r) => r.managerSubmitted)).toBe(true);
    });
  });

  /** What each kind of viewer reads of asha's review, before and after release. */
  async function look(actor: Actor): Promise<ReviewView | 'not found'> {
    try {
      return await as(actor, (s) => getReview(s, reviewOf('asha')));
    } catch (error) {
      if ((error as { code?: string }).code === 'errors.performance.reviewNotFound')
        return 'not found';
      throw error;
    }
  }

  describe('who sees what, before release', () => {
    it('the person sees their own self review and nothing the manager or peers wrote', async () => {
      const seen = (await look(asha)) as ReviewView;
      expect(seen.self?.status).toBe('submitted');
      expect(seen.manager).toBeNull();
      expect(seen.managerRating).toBeNull();
      expect(seen.finalRating).toBeNull();
      expect(seen.peerAnswers).toEqual([]);
      expect(seen.calibrations).toEqual([]);
      expect(seen.released).toBe(false);
      // The same through the person's own entry point.
      const mine = (await as(asha, (s) => myReview(s)))!;
      expect(mine.managerRating).toBeNull();
      expect(JSON.stringify(mine)).not.toContain('Year of asha');
    });

    it('the manager on the cut-off date, those above them, HR and the director read everything', async () => {
      for (const actor of [lead, head, director, hr, hrExec]) {
        const seen = (await look(actor)) as ReviewView;
        expect(seen).not.toBe('not found');
        expect(seen.manager?.rating).toBe(4);
        expect(seen.managerRating).toBe(4);
        expect(seen.peerAnswers).toHaveLength(3);
        // Those who write the review know who the peers are.
        expect(seen.peerAnswers.map((a) => a.authorName).sort()).toEqual(
          [team.names.bala, team.names.chetan, team.names.head].sort(),
        );
      }
    });

    it('a peer, a colleague and an unrelated manager read nothing of it', async () => {
      for (const actor of [bala, chetan, dev, unrelated])
        expect(await look(actor)).toBe('not found');
    });

    it('a manager’s own review is no more open to them than anyone’s', async () => {
      const seen = await as(lead, (s) => getReview(s, reviewOf('lead')));
      expect(seen.relations).toEqual(['subject']);
      expect(seen.managerRating).toBeNull();
      expect(seen.peerAnswers).toEqual([]);
      // HR does not see a review of themselves either: the subject sees only what a subject sees.
    });

    it('a manager’s lists never carry their own review', async () => {
      const list = await as(head, (s) => teamReviews(s));
      expect(list.rows.map((r) => r.name)).not.toContain(team.names.head);
      expect(list.rows.map((r) => r.name)).toContain(team.names.lead);
      // A colleague, a peer or the person themself reads no list of ratings at all.
      for (const actor of [asha, bala, dev]) {
        expect((await rejection(as(actor, (s) => teamReviews(s))))?.code).toBe(
          'errors.core.accessDenied',
        );
      }
      // Another manager's line: dev's review is the head's, so the lead's list never carries it.
      const leadList = await as(lead, (s) => teamReviews(s));
      expect(leadList.rows.map((r) => r.name)).not.toContain(team.names.dev);
    });
  });

  describe('when the line changes during the cycle', () => {
    it('the review stays with the manager on the cut-off date; the new manager can read it', async () => {
      // Bala's seat now reports to the vacant seat above the others, that is, to the head.
      await db()
        .update(positionVersions)
        .set({ reportsToPositionId: team.seats.vacant })
        .where(eq(positionVersions.positionId, team.seats.bala));
      try {
        const seen = await as(lead, (s) => getReview(s, reviewOf('bala')));
        expect(seen.managerChanged).toBe(true);
        expect(seen.managerName).toBe(team.names.lead);
        expect(seen.currentManagerName).toBe(team.names.head);
        expect(seen.relations).toContain('line');
        const newManager = await as(head, (s) => getReview(s, reviewOf('bala')));
        expect(newManager.managerRating).toBe(3);
      } finally {
        await db()
          .update(positionVersions)
          .set({ reportsToPositionId: team.seats.lead })
          .where(eq(positionVersions.positionId, team.seats.bala));
      }
    });
  });

  describe('calibration', () => {
    it('opens when HR moves the cycle on; managers can no longer write', async () => {
      pin('2027-04-26');
      expect((await as(hr, (s) => getReview(s, reviewOf('asha')))).cycle.status).toBe('open');
      expect((await rejection(as(hrExec, (s) => releaseCycle(s, cycleId))))?.code).toBe(
        'errors.core.accessDenied',
      );
      expect((await rejection(as(hr, (s) => releaseCycle(s, cycleId))))?.code).toBe(
        'errors.performance.notCalibration',
      );
      // A submission that arrives while the move to calibration is still uncommitted waits for it and
      // is then refused: it cannot land after calibration has started.
      let finish = () => {};
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let started = () => {};
      const moving = new Promise<void>((resolve) => {
        started = resolve;
      });
      const calibrate = as(hrExec, async (s) => {
        await startCalibration(s, cycleId);
        started();
        await held;
      });
      await moving;
      const late2 = rejection(
        as(head, (s) =>
          saveSelfReview(
            s,
            reviewOf('head'),
            { answers: { self_achievements: 'Just in time' } },
            true,
          ),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      finish();
      await calibrate;
      expect((await late2)?.code).toBe('errors.performance.notOpen');
      const late = await rejection(
        as(lead, (s) => saveManagerReview(s, reviewOf('asha'), { answers: {}, rating: 2 }, true)),
      );
      expect(late?.code).toBe('errors.performance.notOpen');
    });

    it('HR sees everyone and the distribution by name; a manager sees only their own line', async () => {
      const all = await as(hr, (s) => calibrationView(s, cycleId));
      expect(all.hr).toBe(true);
      expect(all.rows.map((r) => r.name).sort()).toEqual(
        [
          team.names.asha,
          team.names.bala,
          team.names.chetan,
          team.names.dev,
          team.names.head,
          team.names.lead,
        ].sort(),
      );
      const four = all.distribution.buckets.find((b) => b.rating === 4)!;
      expect(four.people.map((p) => p.name).sort()).toEqual(
        [team.names.asha, team.names.lead].sort(),
      );

      const leadView = await as(lead, (s) => calibrationView(s, cycleId));
      expect(leadView.hr).toBe(false);
      expect(leadView.rows.map((r) => r.name).sort()).toEqual(
        [team.names.asha, team.names.bala, team.names.chetan].sort(),
      );
      // Three people: no distribution at all, and no names in one for a non-HR role.
      expect(leadView.distribution.suppressed).toBe(true);
      expect(leadView.distribution.buckets).toEqual([]);

      const headView = await as(head, (s) => calibrationView(s, cycleId));
      expect(headView.rows).toHaveLength(5);
      expect(headView.distribution.suppressed).toBe(false);
      expect(headView.distribution.buckets.every((b) => b.people.length === 0)).toBe(true);
      expect(headView.byDepartment).toEqual([]);

      expect((await rejection(as(asha, (s) => calibrationView(s, cycleId))))?.code).toBe(
        'errors.core.accessDenied',
      );
      expect((await rejection(as(bala, (s) => calibrationView(s, cycleId))))?.code).toBe(
        'errors.core.accessDenied',
      );
    });

    it('a rating changes only with a reason, by HR, and leaves a row and an audit entry', async () => {
      expect(
        (
          await rejection(
            as(lead, (s) => adjustRating(s, reviewOf('asha'), 3, 'Lower than the line')),
          )
        )?.code,
      ).toBe('errors.core.accessDenied');
      expect(
        (
          await rejection(
            as(hrExec, (s) => adjustRating(s, reviewOf('asha'), 3, 'Lower than the line')),
          )
        )?.code,
      ).toBe('errors.core.accessDenied');
      expect(
        (await rejection(as(hr, (s) => adjustRating(s, reviewOf('asha'), 3, 'no'))))?.code,
      ).toBe('errors.performance.reason');
      expect(
        (await rejection(as(hr, (s) => adjustRating(s, reviewOf('asha'), 4, 'Same as before it'))))
          ?.code,
      ).toBe('errors.performance.noChange');
      expect(
        (await rejection(as(hr, (s) => adjustRating(s, reviewOf('asha'), 9, 'Outside the scale'))))
          ?.code,
      ).toBe('errors.performance.ratingNotInScale');
      const row = await as(hr, (s) =>
        adjustRating(s, reviewOf('asha'), 3, 'Peers in the department rate lower'),
      );
      expect(row.calibratedRating).toBe(3);
      expect(row.managerRating).toBe(4);
      const history = await db()
        .select()
        .from(performanceCalibrations)
        .where(eq(performanceCalibrations.reviewId, reviewOf('asha')));
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ fromRating: 4, toRating: 3 });
      const [entry] = await db()
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.action, 'performance.calibration.adjust'),
            eq(auditLog.entityId, reviewOf('asha')),
          ),
        )
        .orderBy(desc(auditLog.seq));
      expect(entry).toBeDefined();
      // The calibration is the line's and HR's to read; the person still sees nothing.
      const person = (await look(asha)) as ReviewView;
      expect(person.calibrations).toEqual([]);
      expect(person.finalRating).toBeNull();
      const manager = (await look(lead)) as ReviewView;
      expect(manager.calibrations).toHaveLength(1);
      expect(manager.finalRating).toBe(3);
      const homeRows = await as(hr, (s) => performanceWork(s));
      expect(homeRows.calibration?.cycleName).toBe('FY 2026-27 annual review');
      expect(homeRows.release?.cycleName).toBe('FY 2026-27 annual review');
    });
  });

  describe('release and acknowledgement', () => {
    it('is one audited action by HR, after which the person sees the result and acknowledges it', async () => {
      pin('2027-05-08');
      const summary = await as(hr, (s) => releaseCycle(s, cycleId));
      expect(summary).toEqual({ released: 6, excluded: 1 });
      const [release] = await db()
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.action, 'performance.cycle.release'), eq(auditLog.entityId, cycleId)),
        );
      expect(release).toBeDefined();
      expect((await rejection(as(hr, (s) => releaseCycle(s, cycleId))))?.code).toBe(
        'errors.performance.notCalibration',
      );

      const seen = (await look(asha)) as ReviewView;
      expect(seen.released).toBe(true);
      // The person reads one rating, the one that stands: never the manager's own before it, nor the calibration.
      expect(seen.managerRating).toBeNull();
      expect(seen.finalRating).toBe(3);
      expect(seen.finalLabel).toBe('Meets');
      expect(seen.manager?.answers.manager_summary).toBe('Year of asha.');
      expect(seen.calibrations).toEqual([]);
      // Peers are anonymous on the default template: three answered, so all three are read, unnamed.
      expect(seen.peerAnswers).toHaveLength(3);
      expect(seen.peerAnswers.every((a) => a.authorName === null)).toBe(true);
      expect(seen.peersTooFew).toBe(false);
      // One answer and two answers would point at a colleague: the person reads none and is told why.
      const one = (await as(chetan, (s) => getReview(s, reviewOf('chetan'))))!;
      expect(one.peerAnswers).toEqual([]);
      expect(one.peersTooFew).toBe(true);
      const two = await as(dev, (s) => getReview(s, reviewOf('dev')));
      expect(two.peerAnswers).toEqual([]);
      expect(two.peersTooFew).toBe(true);
      expect(JSON.stringify([one, two])).not.toMatch(
        /Learns fast|Careful with safety|Shares what he knows/,
      );
      // The manager reads them in every case, with the names.
      const managers = await as(lead, (s) => getReview(s, reviewOf('chetan')));
      expect(managers.peerAnswers.map((a) => a.authorName)).toEqual([team.names.bala]);
      expect((await as(head, (s) => getReview(s, reviewOf('dev')))).peerAnswers).toHaveLength(2);
      // Nobody answered for bala: nothing to show, and nothing said about it.
      const none = await as(bala, (s) => getReview(s, reviewOf('bala')));
      expect(none.peerAnswers).toEqual([]);
      expect(none.peersTooFew).toBe(false);
      expect(seen.can.acknowledge).toBe(true);
      expect((await as(asha, (s) => performanceWork(s))).acknowledge).not.toBeNull();

      // The Managers template names its peers.
      const lead2 = await as(lead, (s) => getReview(s, reviewOf('lead')));
      expect(lead2.peerAnswers[0]!.authorName).toBe(team.names.asha);

      // Nobody else gains anything by the release.
      for (const actor of [bala, chetan, dev]) expect(await look(actor)).toBe('not found');
    });

    it('the manager’s rating before calibration is not inside the manager’s words either', async () => {
      const seen = (await look(asha)) as ReviewView;
      expect(seen.manager?.answers.manager_summary).toBe('Year of asha.');
      expect(seen.manager?.rating).toBeNull();
      expect(((await look(lead)) as ReviewView).manager?.rating).toBe(4);
    });

    it('is acknowledged once; the released review is never edited, only amended with a trail', async () => {
      const done = await as(asha, (s) =>
        acknowledgeReview(s, reviewOf('asha'), 'Thank you, noted.'),
      );
      expect(done.acknowledgedAt).not.toBeNull();
      expect(
        (await rejection(as(asha, (s) => acknowledgeReview(s, reviewOf('asha'), null))))?.code,
      ).toBe('errors.performance.alreadyAcknowledged');
      expect(
        (await rejection(as(bala, (s) => acknowledgeReview(s, reviewOf('asha'), null))))?.code,
      ).toBe('errors.performance.reviewNotFound');
      // Not even the database lets a released rating be edited.
      const edit = await refusedByDatabase(
        db()
          .update(performanceReviews)
          .set({ managerRating: 1 })
          .where(eq(performanceReviews.id, reviewOf('asha'))),
      );
      expect(edit).toMatch(/released review cannot be edited/i);

      expect(
        (
          await rejection(
            as(hrExec, (s) =>
              amendReview(s, reviewOf('asha'), 'rating', 4, 'Corrected after an appeal'),
            ),
          )
        )?.code,
      ).toBe('errors.core.accessDenied');
      await as(hr, (s) =>
        amendReview(s, reviewOf('asha'), 'rating', 4, 'Corrected after an appeal'),
      );
      const amended = (await look(asha)) as ReviewView;
      expect(amended.finalRating).toBe(4);
      expect(amended.amendments).toHaveLength(1);
      expect(amended.amendments[0]).toMatchObject({
        before: 3,
        after: 4,
        reason: 'Corrected after an appeal',
      });
      const row = (
        await db()
          .select()
          .from(performanceReviews)
          .where(eq(performanceReviews.id, reviewOf('asha')))
      )[0] as PerformanceReviewRow;
      expect(row.finalRating).toBe(3);
      expect((await as(hrExec, (s) => closeCycle(s, cycleId))).status).toBe('closed');
    });

    it('after release nobody is put in, taken out or given another manager', async () => {
      for (const change of [
        (s: ScopedSession) => includePerson(s, reviewOf('director'), 'Back in after all'),
        (s: ScopedSession) => excludePerson(s, reviewOf('director'), 'Out once more'),
        (s: ScopedSession) =>
          setReviewManager(s, reviewOf('director'), team.persons.head, 'Named too late'),
      ]) {
        expect((await rejection(as(hr, change)))?.code).toBe('errors.performance.reviewReleased');
      }
    });

    it('HR cannot amend their own released review', async () => {
      // The head of the team is also an HR administrator here; their review was released with the rest.
      const hrWhoIsReviewed = await addEmployeeLogin(t, {
        name: team.names.head,
        personId: team.persons.head,
        roleKey: 'hr_admin',
      });
      try {
        const own = await rejection(
          as(hrWhoIsReviewed, (s) =>
            amendReview(s, reviewOf('head'), 'rating', 5, 'Raising my own rating'),
          ),
        );
        expect(own?.code).toBe('errors.performance.ownReview');
      } finally {
        await db()
          .update(people)
          .set({ userId: head.userId })
          .where(eq(people.id, team.persons.head));
      }
    });
  });

  describe('limits that hold on every write', () => {
    it('keeps a person’s goal weights within 100 when a goal is changed, not only when it is set', async () => {
      pin('2027-06-01');
      const goal = (title: string, weight: number) =>
        as(asha, (s) =>
          createGoal(s, {
            level: 'individual',
            title,
            unit: 'count',
            startValue: 0n,
            targetValue: 4n,
            weight,
            dueDate: '2027-09-30',
          }),
        );
      await goal('Next year: first half', 60);
      const second = await goal('Next year: second half', 30);
      const over = await rejection(as(asha, (s) => updateGoal(s, second.id, { weight: 50 }, null)));
      expect(over?.code).toBe('errors.performance.goalWeightOver');
      expect((await as(asha, (s) => updateGoal(s, second.id, { weight: 40 }, null))).applied).toBe(
        true,
      );
    });

    it('gives a company goal only an owner of this organisation', async () => {
      const stranger = await rejection(
        as(hr, (s) =>
          createGoal(s, {
            level: 'company',
            title: 'Owned by a stranger',
            ownerPersonId: '00000000-0000-4000-8000-000000000001',
            unit: 'count',
            startValue: 0n,
            targetValue: 1n,
            weight: 10,
            dueDate: '2027-09-30',
          }),
        ),
      );
      expect(stranger?.code).toBe('errors.performance.personNotFound');
    });
  });

  describe('feedback and 1:1 notes through the year', () => {
    it('feedback reaches the person; the manager reads only what the giver shared', async () => {
      await as(asha, (s) =>
        giveFeedback(s, {
          toPersonId: team.persons.bala,
          kind: 'praise',
          body: 'Great handover on site 4.',
          shareWithManager: false,
        }),
      );
      await as(asha, (s) =>
        giveFeedback(s, {
          toPersonId: team.persons.chetan,
          kind: 'suggestion',
          body: 'Label the cables earlier.',
          shareWithManager: true,
        }),
      );
      expect(
        (
          await rejection(
            as(asha, (s) =>
              giveFeedback(s, {
                toPersonId: team.persons.asha,
                kind: 'praise',
                body: 'Me, myself',
                shareWithManager: false,
              }),
            ),
          )
        )?.code,
      ).toBe('errors.performance.ownFeedback');
      expect(
        (await as(bala, (s) => feedbackAbout(s, team.persons.bala))).map((f) => f.body),
      ).toEqual(['Great handover on site 4.']);
      const aboutBalaForLead = await as(lead, (s) => feedbackAbout(s, team.persons.bala));
      expect(aboutBalaForLead).toEqual([]);
      const aboutChetan = await as(lead, (s) => feedbackAbout(s, team.persons.chetan));
      expect(aboutChetan.map((f) => f.body)).toEqual(['Label the cables earlier.']);
      expect(aboutChetan[0]!.via).toBe('shared');
      // HR reads no one's feedback by virtue of being HR.
      expect(await as(hr, (s) => feedbackAbout(s, team.persons.bala))).toEqual([]);
      expect(
        (await as(asha, (s) => feedbackAbout(s, team.persons.bala))).map((f) => f.via),
      ).toEqual(['given']);
    });

    it('a private 1:1 note is read by its author only', async () => {
      const meeting = await as(lead, (s) =>
        createOneOnOne(s, {
          reportPersonId: team.persons.asha,
          heldOn: '2027-06-02',
          topic: 'Next year',
        }),
      );
      await as(lead, (s) => addNote(s, meeting.id, 'shared', 'Agreed to lead a site next year.'));
      await as(lead, (s) => addNote(s, meeting.id, 'private', 'Worried about her workload.'));
      await as(asha, (s) => addNote(s, meeting.id, 'private', 'Want a raise discussion.'));
      const leadSees = (
        await as(lead, (s) => listOneOnOnes(s, { withPersonId: team.persons.asha }))
      )[0]!;
      expect(leadSees.notes.map((n) => n.body)).toEqual([
        'Agreed to lead a site next year.',
        'Worried about her workload.',
      ]);
      const ashaSees = (await as(asha, (s) => listOneOnOnes(s, {})))[0]!;
      expect(ashaSees.notes.map((n) => n.body)).toEqual([
        'Agreed to lead a site next year.',
        'Want a raise discussion.',
      ]);
      // Not the manager's manager, not HR, not an administrator.
      expect(await as(head, (s) => listOneOnOnes(s, {}))).toEqual([]);
      expect(await as(hr, (s) => listOneOnOnes(s, {}))).toEqual([]);
      expect(
        (await rejection(as(asha, (s) => createOneOnOne(s, { reportPersonId: team.persons.lead }))))
          ?.code,
      ).toBe('errors.performance.personNotFound');
      expect(
        (await rejection(as(lead, (s) => addNote(s, meeting.id, 'shared', '   '))))?.code,
      ).toBe('errors.performance.noteBody');
      expect(
        (await rejection(as(bala, (s) => addNote(s, meeting.id, 'shared', 'Not in this meeting'))))
          ?.code,
      ).toBe('errors.performance.meetingNotFound');
      // The audit entry says that a note was added, never what it says.
      const entries = await db().select().from(auditLog).where(eq(auditLog.entityId, meeting.id));
      expect(
        JSON.stringify(entries, (_key, value) =>
          typeof value === 'bigint' ? String(value) : value,
        ),
      ).not.toContain('workload');
    });
  });
});
