import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import { auditLog, employments, exitCases, people, settlements, users } from '@solarhr/db';
import {
  approveRequest,
  listInbox,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  clearanceView,
  issueHandover,
  openClearance,
  setClearanceLine,
  submitClearance,
} from '@solarhr/module-assets';
import { demoAssetId, seedAssetsForTest } from '@solarhr/module-assets/testing';
import { simplePdf } from '@solarhr/module-joining';
import { reopenEmployment, vacancies } from '@solarhr/module-org';
import {
  cancelSettlement,
  getSettlement,
  myStatements,
  recomputeSettlement,
  settlementBlocks,
} from '@solarhr/module-settlements';
import { seedSettlementsForTest } from '@solarhr/module-settlements/testing';
import {
  clearanceQueue,
  decideExit,
  exitOfPerson,
  getExit,
  interviewFor,
  letterLink,
  listExits,
  myExit,
  openExit,
  prepareLetters,
  rehireEligibility,
  resign,
  restoreAccessAfterReinstatement,
  runExitLetters,
  runOffboardingDaily,
  setOffboardingClockOverride,
  setRehire,
  signatories,
  signLetter,
  signOffItem,
  submitInterview,
  withdrawExit,
} from './index';
import { addDays } from './pure/dates';
import { seedOffboardingForTest } from './testing';

/*
 * The exit of one invented employee, told as one story with the real services and different
 * signed-in users: Sameer resigns; his manager accepts; HR approves a last working day; the
 * departments clear their items and the asset clearance is approved with one recovery; the
 * settlement is already open with the right last day, reason and notice days and carries the
 * recovery once payroll recomputes it; the seat is vacant from the next day; after the last day his
 * staff access is gone while his own letters stay readable; the letters are signed by an authorised
 * signatory and he downloads them. "Today" moves with the module’s own test clock (nothing else moves).
 */

const gate = await databaseTestGate();
// A real (one page) PDF: signing rebuilds it with the signature on it.
const fakeRenderer = {
  fontCss: '',
  render: async () => Buffer.from(simplePdf('Test letter', ['An invented exit letter.'])),
};
const istToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const istNoon = (iso: string) => new Date(`${iso}T12:00:00+05:30`);
const refusal = async (promise: PromiseLike<unknown>) => {
  try {
    await promise;
    return 'NOT REFUSED';
  } catch (error) {
    return (error as { code?: string }).code ?? (error as Error).message;
  }
};

describe.skipIf(!gate.available)(
  'an exit from resignation to left (database)',
  { timeout: 180_000 },
  () => {
    let t: SeededTestDatabase;
    let store: TestObjectStore;
    let employee: Actor;
    let manager: Actor;
    let hrAdmin: Actor;
    let hrExec: Actor;
    let payroll: Actor;
    let director: Actor;
    let itDesk: Actor;
    let adminDesk: Actor;
    let caseId = '';
    let lastDay = '';
    const today = istToday();
    const sameer = () => t.id('person:POS-0005');
    const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
      withScope(t.client.db, actor, work);
    /** The same user holding only these permissions org-wide (a desk role of the demo has none). */
    const desk = (actor: Actor, permissions: string[]): Actor => ({
      ...actor,
      grants: permissions.map((permission) => ({
        permission,
        scopeType: 'all',
        scopeRef: null,
        departmentIds: [],
        roleKey: 'test',
      })),
    });

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      store = await createTestObjectStore();
      await seedSettlementsForTest(t);
      await seedAssetsForTest(t);
      await seedOffboardingForTest(t);
      // Sameer's login is his person record's (as in the demo); said here so the story holds.
      await t.client.db
        .update(people)
        .set({ userId: t.userId('employee') })
        .where(eq(people.id, sameer()));
      employee = await t.actor('employee');
      manager = await t.actor('manager');
      hrAdmin = await t.actor('hradmin');
      hrExec = await t.actor('hrexec');
      payroll = await t.actor('payroll');
      director = await t.actor('director');
      itDesk = desk(await t.actor('interviewer'), ['offboarding.clearance.it']);
      adminDesk = desk(await t.actor('admin'), ['offboarding.clearance.admin']);
      // A helmet he holds: the asset item is pending until the asset clearance is approved.
      await as(hrAdmin, (s) =>
        issueHandover(
          s,
          { personId: sameer(), items: [{ typeId: demoAssetId('type:HELMET'), quantity: 1 }] },
          { store: store.store },
        ),
      );
    }, 900_000);

    afterEach(() => {
      setOffboardingClockOverride(null);
    });

    afterAll(async () => {
      setOffboardingClockOverride(null);
      await store?.cleanup();
      await t?.drop();
    });

    it('the employee resigns; the manager accepts; neither the employee nor the manager can approve it alone', async () => {
      const mine = await as(employee, (s) => myExit(s));
      expect(mine.canResign).toBe(true);
      const raised = await as(employee, (s) => resign(s, { note: 'Moving to another city.' }));
      caseId = raised.id;
      const view = await as(employee, (s) => myExit(s));
      expect(view.exit).toMatchObject({
        stage: 'pending',
        reason: 'resignation',
        noticeStart: today,
      });
      expect(view.canResign).toBe(false);
      // The employee is the subject: nothing of it is in their inbox.
      const inbox = await as(employee, (s) => listInbox(s, {}));
      expect(JSON.stringify(inbox)).not.toContain(caseId);
      expect(await refusal(as(employee, (s) => getExit(s, caseId)))).toBe('errors.core.notFound');
      // The manager accepts (the first step); the case is still pending, now on HR.
      const review = await as(manager, (s) => getExit(s, caseId));
      expect(review.level).toBe('review');
      expect(review.can.decide).toBe(true);
      expect(review.can.setLastDay).toBe(false);
      await as(manager, (s) => decideExit(s, { caseId, action: 'approve' }));
      const after = await as(hrAdmin, (s) => getExit(s, caseId));
      expect(after).toMatchObject({ stage: 'pending', waitingOn: 'HR approves', level: 'full' });
    });

    it('HR approves with a last working day: the employment ends, the settlement opens, the checklist is copied', async () => {
      const view = await as(hrAdmin, (s) => getExit(s, caseId));
      lastDay = addDays(today, 12);
      const early = lastDay < view.notice.ends;
      await as(hrAdmin, (s) =>
        decideExit(s, {
          caseId,
          action: 'approve',
          lastDay,
          release: early ? 'early_release' : 'none',
          releaseReason: early ? 'Asked to join the new employer sooner' : null,
        }),
      );
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      expect(row).toMatchObject({
        stage: 'approved',
        approvedLastDay: lastDay,
        approvedBy: hrAdmin.userId,
        settlementProblem: null,
      });
      const [job] = await t.client.db
        .select()
        .from(employments)
        .where(eq(employments.id, row!.employmentId));
      expect(job).toMatchObject({ endDate: lastDay, endReason: 'Exit' });
      // The settlement was opened with what the case knows and does not claim the end as its own.
      const [settlement] = await t.client.db
        .select()
        .from(settlements)
        .where(eq(settlements.id, row!.settlementId!));
      expect(settlement).toMatchObject({
        lastWorkingDay: lastDay,
        reason: 'resignation',
        noticeRequiredDays: view.notice.requiredDays,
        // Notice from today to the last day, both counted.
        noticeServedDays: 13,
        endedEmployment: false,
        status: 'draft',
      });
      const full = await as(hrAdmin, (s) => getExit(s, caseId));
      expect(full.clearance!.items.map((i) => i.department)).toEqual([
        'IT',
        'Administration',
        'Finance',
        'HR',
      ]);
      expect(full.clearance!.assets).toMatchObject({ cleared: false, outstanding: 1 });
      expect(full.settlement).toMatchObject({ status: 'draft', waitingOnClearance: true });
      const held = () =>
        as(hrAdmin, (s) =>
          settlementBlocks(s, { personId: sameer(), employmentId: row!.employmentId }),
        );
      expect(await held()).toMatchObject([{ code: 'CLEARANCE_PENDING' }]);
      // The deadline is settlements' own.
      expect(full.settlement!.dueOn).toBe(settlement!.dueOn);
      // The seat is vacant from the day after the last working day, not before.
      const seat = t.id('position:POS-0005');
      const before = await as(hrAdmin, (s) => vacancies(s, { asOf: lastDay }));
      expect(before.some((v) => v.positionId === seat)).toBe(false);
      const vacant = await as(hrAdmin, (s) => vacancies(s, { asOf: addDays(lastDay, 1) }));
      expect(vacant.some((v) => v.positionId === seat)).toBe(true);
      // Audit of the approval, without any figure.
      const audit = await t.client.db
        .select()
        .from(auditLog)
        .where(
          and(eq(auditLog.entityId, caseId), eq(auditLog.action, 'offboarding.exit.approved')),
        );
      expect(audit).toHaveLength(1);
    });

    it('each department clears its own item, never the leaver; a refusal needs a note', async () => {
      const queue = await as(itDesk, (s) => clearanceQueue(s));
      const it = queue.find((q) => q.caseId === caseId)!;
      expect(it).toMatchObject({ department: 'IT', status: 'pending' });
      // The IT desk sees the checklist but not the kind of exit.
      const seen = await as(itDesk, (s) => openExit(s, caseId));
      expect(Object.keys(seen).sort()).toEqual([
        'id',
        'items',
        'lastDay',
        'level',
        'person',
        'today',
      ]);
      expect(seen.level === 'clearance' && seen.items.map((i) => i.department)).toEqual(['IT']);
      expect(await refusal(as(itDesk, (s) => getExit(s, caseId)))).toBe('errors.core.notFound');
      expect(
        await refusal(
          as(itDesk, (s) => signOffItem(s, { itemId: it.itemId, status: 'not_cleared' })),
        ),
      ).toBe('errors.offboarding.noteRequired');
      await as(itDesk, (s) => signOffItem(s, { itemId: it.itemId, status: 'cleared' }));
      const items = (await as(hrAdmin, (s) => getExit(s, caseId))).clearance!.items;
      const id = (d: string) => items.find((i) => i.department === d)!.id;
      // Payroll may sign finance, not IT; the employee signs nothing of their own.
      expect(
        await refusal(as(payroll, (s) => signOffItem(s, { itemId: id('IT'), status: 'cleared' }))),
      ).toBe('errors.core.notFound');
      // Without a clearance right it is a permission refusal; holding one, still never their own.
      expect(
        await refusal(
          as(employee, (s) => signOffItem(s, { itemId: id('Finance'), status: 'cleared' })),
        ),
      ).toBe('errors.core.accessDenied');
      expect(
        await refusal(
          as(desk(employee, ['offboarding.clearance.finance']), (s) =>
            signOffItem(s, { itemId: id('Finance'), status: 'cleared' }),
          ),
        ),
      ).toBe('errors.offboarding.ownClearance');
      await as(payroll, (s) => signOffItem(s, { itemId: id('Finance'), status: 'cleared' }));
      await as(adminDesk, (s) =>
        signOffItem(s, { itemId: id('Administration'), status: 'cleared' }),
      );
      await as(hrExec, (s) => signOffItem(s, { itemId: id('HR'), status: 'cleared' }));
      const after = await as(hrAdmin, (s) => getExit(s, caseId));
      expect(after.clearance).toMatchObject({ pending: 1, complete: false });
      expect(after.settlement!.waitingOnClearance).toBe(true);
      // Still held where it binds, with one item (the assets) open.
      const [kase] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      expect(
        await as(hrAdmin, (s) =>
          settlementBlocks(s, { personId: sameer(), employmentId: kase!.employmentId }),
        ),
      ).toHaveLength(1);
    });

    it('the asset clearance is approved with one recovery: the settlement shows it once payroll recomputes', async () => {
      const opened = await as(hrExec, (s) =>
        openClearance(s, { personId: sameer(), clearanceDate: lastDay }),
      );
      const view = await as(hrExec, (s) => clearanceView(s, sameer()));
      await as(hrExec, (s) =>
        setClearanceLine(s, { lineId: view.clearance!.lines[0]!.id, outcome: 'not_returned' }),
      );
      const { approvalRequestId } = await as(hrExec, (s) => submitClearance(s, opened.id));
      await as(hrAdmin, (s) => approveRequest(s, approvalRequestId));
      const full = await as(hrAdmin, (s) => getExit(s, caseId));
      expect(full.clearance).toMatchObject({ complete: true, pending: 0 });
      expect(full.clearance!.assets.cleared).toBe(true);
      expect(full.settlement!.waitingOnClearance).toBe(false);
      // Nobody types the amount: a recompute carries the register's line.
      await as(payroll, (s) => recomputeSettlement(s, { id: full.settlement!.id! }));
      const settlement = await as(payroll, (s) => getSettlement(s, { id: full.settlement!.id! }));
      expect(settlement.assetRecoveries).toEqual([
        expect.objectContaining({ clearanceId: opened.id }),
      ]);
      expect(settlement.recoveries).toEqual([]);
    });

    it('records the exit interview confidentially and rehire eligibility for HR only', async () => {
      const questions = (await as(employee, (s) => interviewFor(s, caseId))).questions;
      const answers = Object.fromEntries(
        questions.map((q) => [
          q.key,
          q.kind === 'rating' ? '4' : q.kind === 'yes_no' ? 'yes' : 'A long commute.',
        ]),
      );
      await as(employee, (s) => submitInterview(s, { caseId, answers }));
      expect((await as(employee, (s) => interviewFor(s, caseId))).answers).toEqual(answers);
      // HR with the reading permission reads; the manager never does; a recorder without it does not.
      expect((await as(hrAdmin, (s) => interviewFor(s, caseId))).answers).toEqual(answers);
      expect(await refusal(as(manager, (s) => interviewFor(s, caseId)))).toBe(
        'errors.core.notFound',
      );
      expect((await as(hrExec, (s) => interviewFor(s, caseId))).answers).toBeNull();
      // No list carries the answers.
      expect(JSON.stringify(await as(hrAdmin, (s) => listExits(s)))).not.toContain(
        'A long commute.',
      );

      await as(hrAdmin, (s) =>
        setRehire(s, { caseId, status: 'eligible', reason: 'Good work, left on good terms.' }),
      );
      expect(await as(hrAdmin, (s) => rehireEligibility(s, { personId: sameer() }))).toMatchObject({
        status: 'eligible',
      });
      expect(await refusal(as(hrExec, (s) => rehireEligibility(s, { personId: sameer() })))).toBe(
        'errors.core.accessDenied',
      );
      expect(JSON.stringify(await as(employee, (s) => myExit(s)))).not.toContain('eligible');
      expect((await as(hrExec, (s) => getExit(s, caseId))).rehire).toBeNull();
    });

    it('refuses letters before the last working day; after it, the day after, access becomes former', async () => {
      expect(
        await refusal(
          as(hrExec, (s) => prepareLetters(s, { caseId, signerUserId: director.userId! })),
        ),
      ).toBe('errors.offboarding.beforeLastDay');
      const nextDay = addDays(lastDay, 1);
      setOffboardingClockOverride(() => istNoon(nextDay));
      const result = await runOffboardingDaily(t.client.db, { now: istNoon(nextDay) });
      expect(result.left).toBeGreaterThanOrEqual(1);
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      expect(row).toMatchObject({ stage: 'left', accessState: 'former' });
      // On the day after, the login holds only the former-employee role.
      const later = await loadActor(t.client.db, {
        orgId: t.orgId,
        userId: t.userId('employee'),
        on: nextDay,
      });
      expect(new Set(later.grants.map((g) => g.roleKey))).toEqual(new Set(['former_employee']));
      expect(later.grants.map((g) => g.permission).sort()).toEqual([
        'offboarding.exit.own',
        'payroll.payslip.own',
        'settlements.statement.own',
      ]);
      // Staff screens refuse; the own exit and settlement statement stay readable.
      expect(await refusal(as(later, (s) => listExits(s)))).toBe('errors.core.accessDenied');
      expect((await as(later, (s) => myExit(s))).exit).toMatchObject({ stage: 'left' });
      await expect(as(later, (s) => myStatements(s))).resolves.toBeDefined();
    });

    it('an authorised signatory (not the leaver) signs the letters and the former employee downloads them', async () => {
      const nextDay = addDays(lastDay, 1);
      setOffboardingClockOverride(() => istNoon(nextDay));
      const signers = await as(hrExec, (s) => signatories(s, caseId));
      expect(signers.map((x) => x.userId)).toContain(director.userId);
      expect(signers.map((x) => x.userId)).not.toContain(employee.userId);
      expect(
        await refusal(
          as(hrExec, (s) => prepareLetters(s, { caseId, signerUserId: employee.userId! })),
        ),
      ).toBe('errors.offboarding.signerIsLeaver');
      expect(
        await as(hrExec, (s) => prepareLetters(s, { caseId, signerUserId: director.userId! })),
      ).toEqual({ queued: ['relieving', 'experience'] });
      expect(
        await runExitLetters(t.client.db, { renderer: fakeRenderer, store: store.store }),
      ).toMatchObject({ ready: 2, failed: 0 });
      const letters = (await as(hrExec, (s) => getExit(s, caseId))).letters!.list;
      expect(letters.map((l) => [l.kind, l.status])).toEqual([
        ['experience', 'ready'],
        ['relieving', 'ready'],
      ]);
      // Only the chosen signatory signs.
      expect(
        await refusal(
          as(hrAdmin, (s) =>
            signLetter(s, { letterId: letters[0]!.id, method: 'typed', typedName: 'Kavita' }),
          ),
        ),
      ).toBe('errors.core.notFound');
      for (const letter of letters)
        await as(director, (s) =>
          signLetter(
            s,
            { letterId: letter.id, method: 'typed', typedName: 'Ananya Demo-Sen' },
            { store: store.store },
          ),
        );
      const former = await loadActor(t.client.db, {
        orgId: t.orgId,
        userId: t.userId('employee'),
        on: nextDay,
      });
      const mine = (await as(former, (s) => myExit(s))).exit!;
      expect(mine.letters.map((l) => l.kind).sort()).toEqual(['experience', 'relieving']);
      const link = await as(former, (s) =>
        letterLink(s, mine.letters[0]!.id, { store: store.store }),
      );
      expect(link.url).toBeTruthy();
    });

    it('disables the login when the access window ends', async () => {
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      const after = addDays(row!.accessUntil!, 1);
      await runOffboardingDaily(t.client.db, { now: istNoon(after) });
      const [user] = await t.client.db
        .select()
        .from(users)
        .where(eq(users.id, t.userId('employee')));
      expect(user!.status).toBe('disabled');
      const [again] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      expect(again!.accessState).toBe('disabled');
    });

    it('the manager sees "leaving on" for an exit they may not read; a resignation can be withdrawn before approval', async () => {
      // Lakshmi (POS-0007) reports to Farhan. Her own login resigns and takes it back.
      await t.client.db
        .update(people)
        .set({ userId: t.userId('interviewer') })
        .where(eq(people.id, t.id('person:POS-0007')));
      const lakshmi = await t.actor('interviewer');
      const { id } = await as(lakshmi, (s) => resign(s, {}));
      // Before approval the manager's job tab shows nothing of it.
      expect(await as(manager, (s) => exitOfPerson(s, t.id('person:POS-0007')))).toBeNull();
      await as(lakshmi, (s) => withdrawExit(s, id));
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, id));
      expect(row!.stage).toBe('withdrawn');
      const [job] = await t.client.db
        .select()
        .from(employments)
        .where(and(eq(employments.id, row!.employmentId), sql`end_date is null`));
      expect(job).toBeDefined();
    });

    it('notices an employment reopened after the last day; HR restores access once, never the person', async () => {
      const [row] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      // The settlement is cancelled and the end put back (here by HR in the organisation's terms).
      await as(payroll, (s) =>
        cancelSettlement(s, { id: row!.settlementId!, reason: 'Reinstated after an appeal' }),
      );
      await as(hrAdmin, (s) =>
        reopenEmployment(s, row!.employmentId, {
          endDate: lastDay,
          endReason: 'Exit',
        }),
      );
      const view = await as(hrAdmin, (s) => getExit(s, caseId));
      expect(view.reopened).toEqual({ on: istToday(), accessState: 'disabled' });
      expect(view.can.restoreAccess).toBe(true);
      // The daily job moves it to reinstated and gives nothing back by itself; twice is the same.
      expect((await runOffboardingDaily(t.client.db)).reinstated).toBe(1);
      expect((await runOffboardingDaily(t.client.db)).reinstated).toBe(0);
      const [moved] = await t.client.db.select().from(exitCases).where(eq(exitCases.id, caseId));
      expect(moved).toMatchObject({ stage: 'reinstated', accessState: 'disabled' });
      // The person cannot press it for themself, even holding the right.
      const self = desk(employee, ['offboarding.case.raise']);
      expect(
        await refusal(
          as(self, (s) => restoreAccessAfterReinstatement(s, { caseId, reason: 'Back at work' })),
        ),
      ).toBe('errors.offboarding.ownExit');
      expect(
        await as(hrAdmin, (s) =>
          restoreAccessAfterReinstatement(s, { caseId, reason: 'Reinstated after an appeal' }),
        ),
      ).toEqual({ restored: true });
      const [user] = await t.client.db
        .select()
        .from(users)
        .where(eq(users.id, t.userId('employee')));
      expect(user!.status).toBe('active');
      const back = await t.actor('employee');
      expect(back.grants.some((g) => g.roleKey === 'employee')).toBe(true);
      expect(back.grants.some((g) => g.roleKey === 'former_employee')).toBe(false);
      // A second press changes nothing and records nothing.
      expect(
        await as(hrAdmin, (s) =>
          restoreAccessAfterReinstatement(s, { caseId, reason: 'Pressed again by mistake' }),
        ),
      ).toEqual({ restored: false });
      const audits = await t.client.db
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.entityId, caseId),
            eq(auditLog.action, 'offboarding.exit.access_restored'),
          ),
        );
      expect(audits).toHaveLength(1);
    });
  },
);
