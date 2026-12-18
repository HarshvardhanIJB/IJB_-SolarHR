import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { approvalRequests, exitCases, people } from '@solarhr/db';
import {
  approveRequest,
  createDelegation,
  loadActor,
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
  punch,
  registerAttendanceApprovals,
  requestRegularisation,
} from '@solarhr/module-attendance';
import { applyForLeave, registerLeaveSeams, runAccrual } from '@solarhr/module-leave';
import {
  closeSentBack,
  decideExit,
  raiseExit,
  resign,
  withdrawExit,
} from '@solarhr/module-offboarding';
import { addEmployeeLogin, grantRole, ist, pinClocks, seedHomeForTest } from './testing';
import {
  delegateCandidates,
  bulkApprove,
  delegationsView,
  inboxView,
  requestDetailView,
  loadHome,
  loadOrganisation,
  loadTeam,
  mineView,
  navAccess,
  visibleEntryIds,
  type HomeData,
} from './index';

/*
 * Database tests: what each person's home, team and organisation spaces gather, and that every read
 * keeps to the person's scope. Dates are fixed and the clocks pinned (Friday 6 November 2026,
 * 10:00 in the organisation's zone), so the tests pass at any hour and on any day. People are the
 * invented demo staff: Sameer (employee) reports to Farhan (manager); Kavita is HR.
 */

const gate = await databaseTestGate();
const NOW = ist('2026-11-06', '10:00');
const TODAY = '2026-11-06';

/** Keys that would carry pay or an identifier: none may appear anywhere in what the spaces return. */
const FORBIDDEN_KEY =
  /(^|_|[a-z])(pan|aadhaar|aadhar|uan|esic|bank|salary|ctc|amount|ifsc|passport)/i;
function leakedKeys(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leakedKeys(v, `${path}[${i}]`));
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.entries(value).flatMap(([k, v]) => [
      ...(FORBIDDEN_KEY.test(k) ? [`${path}.${k}`] : []),
      ...leakedKeys(v, `${path}.${k}`),
    ]);
  }
  return [];
}

describe.skipIf(!gate.available)('home, team and organisation spaces (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor;
  let farhan: Actor;
  let kavita: Actor;
  let lakshmi: Actor;
  let sameerPerson: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHomeForTest(t);
    registerLeaveSeams();
    registerAttendanceApprovals();
    pinClocks(() => NOW);
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    sameerPerson = t.id('person:POS-0005');
    lakshmi = await addEmployeeLogin(t, {
      name: 'Lakshmi Demo-Test',
      personId: t.id('person:POS-0007'),
    });
    await as(kavita, (s) => runAccrual(s, { from: '2026-01-01', to: TODAY }, { now: NOW }));
  }, 300_000);
  afterAll(() => {
    pinClocks(null);
    return t?.drop();
  });

  const typeId = async (code: string) => {
    const { leaveTypes } = await import('@solarhr/db');
    const [row] = await t.client.db
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(and(eq(leaveTypes.orgId, t.orgId), eq(leaveTypes.code, code)));
    return row!.id;
  };

  it('gives an employee a home with their own punch, leave balances and holidays, and nothing about others', async () => {
    const home = await as(sameer, (s) => loadHome(s, { now: NOW }));
    expect(home.today).toBe(TODAY);
    expect(home.hasPerson).toBe(true);
    expect(home.firstName).toBe('Sameer');
    expect(home.punch).toMatchObject({ next: 'in', count: 0 });
    expect(home.leave!.balances.length).toBeGreaterThan(0);
    expect(home.leave!.balances.every((b) => b.availableMilli >= 0)).toBe(true);
    expect(leakedKeys(home)).toEqual([]);
    expect(home.payslip).toBeNull();
  });

  it('punches from the home and shows the state change', async () => {
    await as(sameer, (s) =>
      punch(s, { idempotencyKey: 'home-test-punch-1', source: 'web' }, { now: NOW }),
    );
    const home = await as(sameer, (s) => loadHome(s, { now: NOW }));
    expect(home.punch).toMatchObject({ next: 'out', count: 1 });
  });

  describe('work waiting for the manager', () => {
    let leaveRequestId: string;
    it('puts a leave request and a regularisation in the manager’s inbox and home, each with who asked', async () => {
      const row = await as(sameer, async (s) =>
        applyForLeave(s, {
          leaveTypeId: await typeId('EL'),
          fromDate: '2026-11-10',
          toDate: '2026-11-11',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Family function out of town',
        }),
      );
      leaveRequestId = row.id;
      await as(sameer, (s) =>
        requestRegularisation(
          s,
          { workDate: '2026-11-05', kind: 'wfh', reason: 'Worked from home on Thursday' },
          { now: NOW },
        ),
      );
      const inbox = await as(farhan, (s) => inboxView(s, { now: NOW }));
      expect(inbox.rows.map((r) => r.entityType).sort()).toEqual([
        'attendance.regularisation',
        'leave.request',
      ]);
      expect(inbox.rows.every((r) => r.makerName === 'Sameer Demo-Patil')).toBe(true);
      expect(inbox.rows.every((r) => r.delegatedBy === null)).toBe(true);
      const home = await as(farhan, (s) => loadHome(s, { now: NOW }));
      const kinds = home.needsOrdered.filter((n) => n.kind === 'approvals');
      expect(kinds.map((n) => n.entityType).sort()).toEqual([
        'attendance.regularisation',
        'leave.request',
      ]);
      expect(home.needs.total).toBeGreaterThanOrEqual(2);
    });

    it('shows the employee where each request stands, and the engine refuses the maker', async () => {
      const mine = await as(sameer, (s) => mineView(s));
      expect(mine.map((r) => r.status)).toEqual(['pending', 'pending']);
      expect(mine.every((r) => r.stepName !== null)).toBe(true);
      expect(mine.every((r) => r.canWithdraw)).toBe(true);
      const own = await as(sameer, (s) => inboxView(s, { now: NOW }));
      expect(own.rows).toEqual([]);
      const [request] = await t.client.db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, leaveRequestId));
      await expect(
        as(sameer, (s) => approveRequest(s, request!.id, { comment: null })),
      ).rejects.toThrow();
    });

    it('shows the team space: only the manager’s own line, who is in, the leave waiting and the work waiting', async () => {
      const team = await as(farhan, (s) => loadTeam(s, { now: NOW }));
      expect(team.today).toBe(TODAY);
      const names = team.members.map((m) => m.name);
      expect(names).toContain('Sameer Demo-Patil');
      expect(names).not.toContain('Kavita Demo-Rao');
      expect(names).not.toContain('Farhan Demo-Sheikh');
      const me = team.members.find((m) => m.name === 'Sameer Demo-Patil')!;
      expect(me.presence).toBe('in');
      expect(me.level).toBe('basic');
      expect(team.counts.in).toBeGreaterThanOrEqual(1);
      expect(team.waiting.map((w) => w.entityType).sort()).toEqual([
        'attendance.regularisation',
        'leave.request',
      ]);
      expect(team.waiting.every((w) => w.makerName === 'Sameer Demo-Patil')).toBe(true);
      const leave = team.calendar.days
        .flatMap((d) => d.entries)
        .find((e) => e.kind === 'leave_waiting');
      expect(leave?.title).toBe('Sameer Demo-Patil');
      expect(leakedKeys(team)).toEqual([]);
    });

    it('keeps the employee out of the team space and the manager’s inbox', async () => {
      const team = await as(sameer, (s) => loadTeam(s, { now: NOW }));
      expect(team.members).toEqual([]);
      expect(team.waiting).toEqual([]);
      const access = await as(sameer, (s) => navAccess(s));
      expect(access.hasReports).toBe(false);
      expect(visibleEntryIds(access)).not.toContain('team');
      const other = await as(lakshmi, (s) => inboxView(s, { now: NOW }));
      expect(other.rows).toEqual([]);
    });

    it('sends the regularisation back and approves the leave; the employee’s home shows the outcome', async () => {
      const inbox = await as(farhan, (s) => inboxView(s, { now: NOW }));
      const reg = inbox.rows.find((r) => r.entityType === 'attendance.regularisation')!;
      const leave = inbox.rows.find((r) => r.entityType === 'leave.request')!;
      await as(farhan, (s) =>
        sendBackRequest(
          s,
          reg.requestId,
          { comment: 'Please attach the manager note' },
          { now: NOW },
        ),
      );
      await as(farhan, (s) =>
        approveRequest(s, leave.requestId, { comment: 'Enjoy the break' }, { now: NOW }),
      );
      const home: HomeData = await as(sameer, (s) => loadHome(s, { now: NOW }));
      expect(home.needs.now.map((n) => n.kind)).toContain('sent_back');
      expect(home.leave!.next).toMatchObject({ fromDate: '2026-11-10', status: 'approved' });
      expect(home.requests.map((r) => r.status).sort()).toEqual(['approved', 'sent_back']);
      expect((await as(farhan, (s) => inboxView(s, { now: NOW }))).rows).toEqual([]);
    });
  });

  describe('delegation', () => {
    it('lists the work for the delegate marked as delegated, and keeps others out', async () => {
      const home = await as(sameer, (s) => loadHome(s, { now: NOW }));
      expect(home.hasPerson).toBe(true);
      await as(sameer, async (s) =>
        applyForLeave(s, {
          leaveTypeId: await typeId('EL'),
          fromDate: '2026-11-17',
          toDate: '2026-11-17',
          startPortion: 'full',
          endPortion: 'full',
          reason: 'Personal errand to run',
        }),
      );
      await as(farhan, (s) =>
        createDelegation(s, {
          delegateId: kavita.userId!,
          startsOn: TODAY,
          endsOn: '2026-11-20',
          reason: 'On site visit',
        }),
      );
      const delegate = await as(kavita, (s) => inboxView(s, { now: NOW }));
      const delegated = delegate.rows.filter((r) => r.delegatedBy !== null);
      expect(delegated).toHaveLength(1);
      expect(delegated[0]).toMatchObject({
        entityType: 'leave.request',
        delegatedBy: 'Farhan Demo-Sheikh',
      });
      const view = await as(kavita, (s) => delegationsView(s, { now: NOW }));
      expect(view.delegations[0]).toMatchObject({
        direction: 'received',
        state: 'active',
        otherName: 'Farhan Demo-Sheikh',
      });
      const mine = await as(farhan, (s) => delegationsView(s, { now: NOW }));
      expect(mine.delegations[0]).toMatchObject({
        direction: 'given',
        otherName: 'Kavita Demo-Rao',
      });
      // The delegate's own home counts it; a stranger's does not.
      const kavitaHome = await as(kavita, (s) => loadHome(s, { now: NOW }));
      expect(kavitaHome.needsOrdered.some((n) => n.kind === 'approvals')).toBe(true);
      expect((await as(lakshmi, (s) => inboxView(s, { now: NOW }))).rows).toEqual([]);
    });

    it('offers colleagues with a login as delegates, never the person themselves', async () => {
      const found = await as(kavita, (s) => delegateCandidates(s, 'Farhan'));
      expect(found.map((f) => f.name)).toContain('Farhan Demo-Sheikh');
      const self = await as(kavita, (s) => delegateCandidates(s, 'Kavita'));
      expect(self.map((f) => f.name)).not.toContain('Kavita Demo-Rao');
    });
  });

  describe('organisation space', () => {
    it('lists holidays at the viewer’s place, open vacancies and policies; headcount only with position access', async () => {
      const employee = await as(sameer, (s) => loadOrganisation(s, { db: t.client.db, now: NOW }));
      expect(employee.today).toBe(TODAY);
      expect(employee.headcount).toBeNull();
      expect(employee.holidays!.every((h) => h.date >= TODAY)).toBe(true);
      expect(leakedKeys(employee)).toEqual([]);
      const hr = await as(kavita, (s) => loadOrganisation(s, { db: t.client.db, now: NOW }));
      expect(hr.headcount!.approved).toBeGreaterThan(0);
      expect(hr.headcount!.filled + hr.headcount!.open).toBe(hr.headcount!.approved);
      expect(hr.vacancies.length).toBe(employee.vacancies.length);
    });
  });

  describe('HR administrator', () => {
    it('sees the whole organisation’s work and no pay or identifier anywhere in the home', async () => {
      const home = await as(kavita, (s) => loadHome(s, { now: NOW }));
      expect(leakedKeys(home)).toEqual([]);
      const access = await as(kavita, (s) => navAccess(s));
      expect(access.hasPerson).toBe(true);
    });
  });

  describe('how many queries a load makes', () => {
    /** Counts the statements sent to the database while `work` runs (every `query` on a connection). */
    async function countQueries(work: () => Promise<unknown>): Promise<number> {
      const original = pg.Client.prototype.query;
      let count = 0;
      pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
        count += 1;
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof original;
      try {
        await work();
      } finally {
        pg.Client.prototype.query = original;
      }
      return count;
    }

    it('stays within a fixed budget however many rows there are (no query per row)', async () => {
      const employee = await countQueries(() => as(sameer, (s) => loadHome(s, { now: NOW })));
      const manager = await countQueries(() => as(farhan, (s) => loadHome(s, { now: NOW })));
      const hr = await countQueries(() => as(kavita, (s) => loadHome(s, { now: NOW })));
      const team = await countQueries(() => as(farhan, (s) => loadTeam(s, { now: NOW })));
      // Figures reported in the handoff note (docs/handoffs/WP-24.md): one transaction, one read after another.
      process.stdout.write(
        `queries: home employee ${employee}, manager ${manager}, hr ${hr}, team ${team}\n`,
      );
      // The counter must be seeing the queries: a budget is met by counting nothing.
      expect(employee).toBeGreaterThan(20);
      expect(employee).toBeLessThan(150);
      expect(manager).toBeLessThan(200);
      expect(hr).toBeLessThan(200);
      expect(team).toBeLessThan(250);
    });

    it('does not grow with the number of waiting requests', async () => {
      const before = await countQueries(() => as(farhan, (s) => loadHome(s, { now: NOW })));
      for (const day of ['2026-12-07', '2026-12-08', '2026-12-09']) {
        await as(sameer, async (s) =>
          applyForLeave(s, {
            leaveTypeId: await typeId('EL'),
            fromDate: day,
            toDate: day,
            startPortion: 'full',
            endPortion: 'full',
            reason: 'A day set aside for the test.',
          }),
        );
      }
      const after = await countQueries(() => as(farhan, (s) => loadHome(s, { now: NOW })));
      expect(after).toBe(before);
    });
  });

  describe('the sheet: dates in the organisation’s days, facts from the owning module', () => {
    it('shows the organisation’s date for a request made just after local midnight (never the UTC day)', async () => {
      const lateNight = ist('2026-11-06', '00:30');
      expect(lateNight.toISOString().slice(0, 10)).toBe('2026-11-05');
      await as(sameer, (s) =>
        requestRegularisation(
          s,
          {
            workDate: '2026-11-04',
            kind: 'missed_punch',
            requestedIn: ist('2026-11-04', '09:00').toISOString(),
            requestedOut: ist('2026-11-04', '18:00').toISOString(),
            reason: 'Forgot to punch on the site visit',
          },
          { now: lateNight },
        ),
      );
      const row = (await as(farhan, (s) => inboxView(s, { now: lateNight }))).rows.find(
        (r) => r.entityType === 'attendance.regularisation' && r.title.includes('2026-11-04'),
      )!;
      expect(row.submittedOn).toBe('2026-11-06');
      const detail = await as(farhan, (s) =>
        requestDetailView(s, row.requestId, { now: lateNight }),
      );
      expect(detail.request.submittedOn).toBe('2026-11-06');
      expect(detail.trail[0]!.occurredOn).toBe('2026-11-06');
      expect(JSON.stringify(detail)).not.toContain('2026-11-05');
      await as(farhan, (s) =>
        sendBackRequest(
          s,
          row.requestId,
          { comment: 'Please add the site note' },
          { now: lateNight },
        ),
      );
      const after = await as(sameer, (s) =>
        requestDetailView(s, row.requestId, { now: lateNight }),
      );
      expect(after.trail.at(-1)!.occurredOn).toBe('2026-11-06');
    });

    it('gives the approver the leave facts: type, dates, length, reason and what is available', async () => {
      const row = (await as(farhan, (s) => inboxView(s, { now: NOW }))).rows.find(
        (r) => r.entityType === 'leave.request',
      )!;
      expect(row.summary).toMatchObject({ kind: 'leave_request', typeName: 'Earned leave' });
      const detail = await as(farhan, (s) => requestDetailView(s, row.requestId, { now: NOW }));
      expect(detail.facts.state).toBe('ok');
      const facts = (detail.facts as Extract<typeof detail.facts, { state: 'ok' }>).facts;
      expect(facts).toMatchObject({
        kind: 'leave_request',
        typeName: 'Earned leave',
        startPortion: 'full',
      });
      expect((facts as { availableMilli: number | null }).availableMilli).toBeGreaterThan(0);
      expect((facts as { reason: string }).reason.length).toBeGreaterThan(5);
      expect(leakedKeys(detail)).toEqual([]);
    });

    it('keeps the decision for a delegate who cannot read the request, and says the details are not available', async () => {
      await as(farhan, (s) =>
        createDelegation(s, {
          delegateId: lakshmi.userId!,
          startsOn: TODAY,
          endsOn: '2026-11-20',
          reason: 'Cover',
        }),
      );
      const row = (await as(lakshmi, (s) => inboxView(s, { now: NOW }))).rows.find(
        (r) => r.entityType === 'leave.request' && r.delegatedBy,
      )!;
      const detail = await as(lakshmi, (s) => requestDetailView(s, row.requestId, { now: NOW }));
      expect(detail.can.decide).toBe(true);
      expect(detail.facts).toEqual({ state: 'unavailable' });
      // HR can read it, so the same request shows its facts there.
      const hr = await as(kavita, (s) => requestDetailView(s, row.requestId, { now: NOW }));
      expect(hr.facts.state).toBe('ok');
    });
  });

  describe('approving together (the module’s own service)', () => {
    it('approves the routine kinds, refuses what is not in the caller’s inbox, and never goes around the safe list', async () => {
      const waiting = (await as(farhan, (s) => inboxView(s, { now: NOW }))).rows.filter(
        (r) => r.entityType === 'leave.request',
      );
      expect(waiting.length).toBeGreaterThanOrEqual(2);
      const stranger = '00000000-0000-4000-8000-000000000001';
      const results = await bulkApprove(
        t.client.db,
        farhan,
        { ids: [waiting[0]!.requestId, waiting[1]!.requestId, stranger], comment: 'Fine' },
        { now: NOW },
      );
      expect(results.map((r) => r.ok)).toEqual([true, true, false]);
      expect(results[2]).toMatchObject({ error: 'errors.home.notBulkSafe' });
    });
  });

  it('never reads another person’s person row for an employee’s team query', async () => {
    const rows = await t.client.db.select({ id: people.id }).from(people);
    expect(rows.length).toBeGreaterThan(5);
    const team = await as(sameer, (s) => loadTeam(s, { now: NOW }));
    expect(team.members.map((m) => m.personId)).not.toContain(sameerPerson);
  });

  it('never asks HR to raise a proposed exit of their own', async () => {
    const own = t.id('person:POS-0002');
    await t.client.db.update(people).set({ userId: null }).where(eq(people.userId, kavita.userId!));
    await t.client.db.update(people).set({ userId: kavita.userId }).where(eq(people.id, own));
    const propose = (personId: string) =>
      t.client.pool.query(
        `insert into exit_cases (org_id, person_id, employment_id, reason, origin, stage, raised_on,
                                 notice_start, proposed_last_day, proposal_key)
         select e.org_id, e.person_id, e.id, 'end_of_contract', 'proposed', 'proposed', $2, $2,
                '2027-01-31', 'test:' || e.id
           from employments e
          where e.person_id = $1 and e.continued_by_employment_id is null`,
        [personId, TODAY],
      );
    const proposals = async () =>
      (await as(kavita, (s) => loadHome(s, { now: NOW }))).needsOrdered.filter(
        (n) => n.kind === 'exit_proposal',
      );
    await propose(own);
    expect(await proposals()).toEqual([]);
    await propose(t.id('person:POS-0011'));
    expect(await proposals()).toMatchObject([{ count: 1 }]);
  });

  it('shows a leaver the same home when a request they cannot see stands beside their resignation', async () => {
    // The day offboarding reads is the real one; this home's own clock stays pinned.
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
    const today = day.format(new Date());
    const far = day.format(new Date(Date.now() + 150 * 86_400_000));
    const leaver = await loadActor(t.client.db, { orgId: t.orgId, userId: lakshmi.userId! });
    const needs = async () => (await as(leaver, (s) => loadHome(s, { now: NOW }))).needsOrdered;
    const plain = await as(leaver, (s) => resign(s, {}));
    const ordinary = await needs();
    await as(leaver, (s) => withdrawExit(s, plain.id));
    await as(await t.actor('hrexec'), (s) =>
      raiseExit(s, {
        personId: t.id('person:POS-0007'),
        reason: 'termination',
        noticeStart: today,
        lastDay: far,
        release: 'none',
      }),
    );
    await as(leaver, (s) => resign(s, {}));
    expect(await needs()).toEqual(ordinary);
  });

  it('shows one entry, HR’s, for a resignation HR closed', async () => {
    const leaver = await loadActor(t.client.db, { orgId: t.orgId, userId: lakshmi.userId! });
    const [row] = await t.client.db
      .select()
      .from(exitCases)
      .where(and(eq(exitCases.personUserId, lakshmi.userId!), eq(exitCases.stage, 'pending')));
    const approverId = (
      await t.client.pool.query<{ id: string }>(
        `select approver_id as id from approval_assignments
          where request_id = $1 and status = 'pending' limit 1`,
        [row!.approvalRequestId],
      )
    ).rows[0]!.id;
    const approver = await loadActor(t.client.db, { orgId: t.orgId, userId: approverId });
    await as(approver, (s) =>
      decideExit(s, { caseId: row!.id, action: 'send_back', comment: 'Name the handover' }),
    );
    await as(await t.actor('hradmin'), (s) =>
      closeSentBack(s, { caseId: row!.id, reason: 'Not sent again (invented)' }),
    );
    const view = await as(leaver, (s) =>
      requestDetailView(s, row!.approvalRequestId!, { now: NOW }),
    );
    expect(view.trail.filter((e) => e.action === 'withdraw')).toMatchObject([
      { closedByHr: true, comment: 'Not sent again (invented)' },
    ]);
    expect(view.trail.filter((e) => e.closedByHr)).toHaveLength(1);

    // The person's own lists say the same: HR closed it, they did not take it back.
    const mine = await as(leaver, (s) => mineView(s));
    expect(mine.find((r) => r.id === row!.approvalRequestId)).toMatchObject({
      status: 'withdrawn',
      closedByHr: true,
    });
    const home = await as(leaver, (s) => loadHome(s, { now: NOW }));
    expect(home.requests.find((r) => r.id === row!.approvalRequestId)).toMatchObject({
      status: 'withdrawn',
      closedByHr: true,
    });
  });
});
