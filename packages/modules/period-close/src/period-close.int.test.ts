import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendancePunches,
  auditLog,
  notifications,
  periodCloseSignoffs,
  periodCloseSnapshots,
  ruleVersions,
} from '@solarhr/db';
import {
  AccessDeniedError,
  approveRequest,
  overtimeNotUsed,
  proposeOvertimeSetting,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  DEFAULT_DAY_CODES,
  recomputeForPeople,
  requestRegularisation,
  saveCodeSet,
  setClockOverride,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import {
  applyForLeave,
  listLeaveTypes,
  lossOfPay,
  registerLeaveSeams,
  reverseLossOfPay,
  runAccrual,
  setLeaveClockOverride,
} from '@solarhr/module-leave';
import { createDraft, submitDraft } from '@solarhr/module-rules';
import {
  computePeriodOvertime,
  convertRemainingAbsences,
  lineOverview,
  listAdjustments,
  listOvertime,
  markSnapshotUsed,
  myTeam,
  openOvertime,
  payableDays,
  periodsFor,
  personDays,
  preCloseChecks,
  prepareClose,
  previewPayableDays,
  requestLateLossOfPay,
  requestReopen,
  sendBack,
  setPeriodCloseClockOverride,
  signOff,
} from './index';
import {
  addEmployeeLogin,
  addWorkedDay,
  createTeamFixture,
  grantRole,
  seedPeriodCloseForTest,
  TEST_PERIOD,
  workingDays,
  type TeamFixture,
} from './testing';

/*
 * Database tests of verification up the reporting line and period close, told as one story with a
 * team of invented people under a prefix of their own: a three-level line with a vacant seat, a
 * joiner inside the period, an unexplained absence the employee regularises, sign-off in turn,
 * a change after sign-off that makes exactly one person stale, HR sign-off on a manager's behalf,
 * overtime, pre-close checks, close by a second person, the lock reaching attendance and leave,
 * payable days, corrections after close, reopen and "used by payroll". Every date is fixed and the
 * clocks are pinned (28 October 2026, 10:00 in India), so the tests pass at any hour and on any day.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));
const TODAY = '2026-10-28'; // three days after the period, two before its cut-off
const NOW = ist(TODAY, '10:00');
const pin = (fn: (() => Date) | null) => {
  setClockOverride(fn);
  setLeaveClockOverride(fn);
  setPeriodCloseClockOverride(fn);
};

const ABSENT_DAY = '2026-10-14'; // asha: no punches (unexplained absence)
const DEV_ABSENT = '2026-10-15'; // dev: stays absent until HR converts it
const OT_DAY = '2026-10-06'; // asha works 75 minutes over
const SHORT_OT_DAY = '2026-10-07'; // bala works 20 minutes over (below the minimum)
const CHANGE_DAY = '2026-10-08'; // bala's day changes after the sign-off
const HOLIDAY = '2026-10-02'; // demo calendar: Gandhi Jayanti

describe.skipIf(!gate.available)('period close (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  let admin: Actor;
  let payroll: Actor;
  const login = {} as Record<'director' | 'head' | 'lead' | 'asha' | 'bala' | 'dev', Actor>;
  let periodId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const db = () => t.client.db;
  const approvalOf = async (entityId: string) => {
    const [row] = await db()
      .select()
      .from(approvalRequests)
      .where(eq(approvalRequests.entityId, entityId));
    return row!;
  };
  const approve = async (actor: Actor, entityId: string) => {
    const approval = await approvalOf(entityId);
    return as(actor, (s) => approveRequest(s, approval.id, { comment: null }, { now: NOW }));
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedPeriodCloseForTest(t);
    registerLeaveSeams();
    pin(() => NOW);
    fx = await createTeamFixture(db(), t.orgId, { prefix: 'WPC' });
    for (const key of ['director', 'head', 'lead'] as const) {
      login[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'hiring_manager',
      });
    }
    for (const key of ['asha', 'bala', 'dev'] as const) {
      login[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'employee',
      });
    }
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    payroll = await grantRole(t, 'payroll', 'payroll');
    await as(hr, (s) => runAccrual(s, { from: '2026-01-01', to: TODAY }, { now: NOW }));

    // Worked days for everyone on every working day of the period, except the planned absences.
    const days = workingDays(TEST_PERIOD.from, TEST_PERIOD.to, [HOLIDAY]);
    for (const key of ['director', 'head', 'lead', 'asha', 'bala', 'dev', 'chetan'] as const) {
      const start = key === 'chetan' ? '2026-10-12' : '2020-01-01';
      for (const date of days) {
        if (date < start) continue;
        if (key === 'asha' && date === ABSENT_DAY) continue;
        if (key === 'dev' && date === DEV_ABSENT) continue;
        if (key === 'asha' && date === OT_DAY)
          await addWorkedDay(db(), t.orgId, fx.persons[key], date, '09:00', '19:15');
        else if (key === 'bala' && date === SHORT_OT_DAY)
          await addWorkedDay(db(), t.orgId, fx.persons[key], date, '09:00', '18:20');
        else if (key === 'lead' && date === OT_DAY)
          await addWorkedDay(db(), t.orgId, fx.persons[key], date, '09:00', '19:30');
        else await addWorkedDay(db(), t.orgId, fx.persons[key], date);
      }
    }
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
    );
    periodId = period!.id;
  }, 300_000);
  afterAll(() => {
    pin(null);
    return t?.drop();
  });

  describe('periods', () => {
    it('are made from the cycle: 26 September to 25 October, cut-off five days after', async () => {
      const [p] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: '2026-10-01', to: '2026-10-01' }),
      );
      expect(p).toMatchObject({
        id: periodId,
        fromDate: '2026-09-26',
        toDate: '2026-10-25',
        cutOffDate: '2026-10-30',
        status: 'open',
        currentVersion: 0,
      });
    });
  });

  describe('the line, read live from seats', () => {
    it('passes the people of a vacant seat to the next filled seat above, and the top to HR', async () => {
      const view = await as(hr, (s) => lineOverview(s, { periodId }));
      const group = (key: string) => view.groups.find((g) => g.key === key)!;
      expect(group('hr').members.map((m) => m.fullName)).toEqual([fx.names.director]);
      expect(group(fx.persons.director).members.map((m) => m.fullName)).toEqual([fx.names.head]);
      // Dev sits under a vacant supervisor seat: the head confirms dev, beside the lead.
      expect(
        group(fx.persons.head)
          .members.map((m) => m.personId)
          .sort(),
      ).toEqual([fx.persons.lead, fx.persons.dev].sort());
      expect(group(fx.persons.lead).members.map((m) => m.fullName)).toEqual([
        fx.names.asha,
        fx.names.bala,
        fx.names.chetan,
      ]);
      expect(view.totals).toEqual({ people: 7, confirmed: 0, stale: 0, unconfirmed: 7 });
      expect(view.daysToCutOff).toBe(2);
      expect(view.overdue).toBe(false);
    });

    it('passes over a seat holder who may not confirm a team, as if the seat were vacant', async () => {
      // The lead keeps a login but loses the role that grants period.verify.team (ended yesterday).
      const ended = await t.client.pool.query<{ id: string }>(
        `update role_assignments set effective_to = $2::date - 1 where user_id = $1 returning id`,
        [login.lead.userId, TODAY],
      );
      expect(ended.rowCount).toBe(1);
      try {
        const view = await as(hr, (s) => lineOverview(s, { periodId }));
        expect(view.groups.map((g) => g.key)).not.toContain(fx.persons.lead);
        // The lead's people go to the next seat up that may confirm them: the head.
        expect(
          view.groups
            .find((g) => g.key === fx.persons.head)!
            .members.map((m) => m.personId)
            .sort(),
        ).toEqual(
          [
            fx.persons.lead,
            fx.persons.dev,
            fx.persons.asha,
            fx.persons.bala,
            fx.persons.chetan,
          ].sort(),
        );
        // The head sees them as their own team.
        const head = await as(login.head, (s) => myTeam(s, { periodId }));
        expect(head.members).toHaveLength(5);
      } finally {
        await t.client.pool.query(`update role_assignments set effective_to = null where id = $1`, [
          ended.rows[0]!.id,
        ]);
      }
      const again = await as(hr, (s) => lineOverview(s, { periodId }));
      expect(again.groups.find((g) => g.key === fx.persons.lead)!.members).toHaveLength(3);
    });

    it('says HR confirms someone with nobody above them who can, and names the manager otherwise', async () => {
      const top = await as(login.director, (s) => myTeam(s, { periodId }));
      expect(top.confirmer).toEqual({ personId: null, name: null, hr: true });
      const lead = await as(login.lead, (s) => myTeam(s, { periodId }));
      expect(lead.confirmer).toEqual({
        personId: fx.persons.head,
        name: fx.names.head,
        hr: false,
      });
    });

    it('names the next person up who may confirm, and HR when nobody up the line may', async () => {
      /** Ends the role that grants period.verify.team the day before, for the work only. */
      const without = async (keys: ('head' | 'director')[], work: () => Promise<void>) => {
        const users = keys.map((key) => login[key].userId);
        const ended = await t.client.pool.query<{ id: string }>(
          `update role_assignments set effective_to = $2::date - 1
            where user_id = any($1::uuid[]) returning id`,
          [users, TODAY],
        );
        expect(ended.rowCount).toBe(keys.length);
        try {
          await work();
        } finally {
          await t.client.pool.query(
            `update role_assignments set effective_to = null where id = any($1::uuid[])`,
            [ended.rows.map((r) => r.id)],
          );
        }
      };
      /** Who the lead is told confirms them, and the group the lead is in on the whole line. */
      const leadIs = async () => {
        const { confirmer } = await as(login.lead, (s) => myTeam(s, { periodId }));
        const line = await as(hr, (s) => lineOverview(s, { periodId }));
        const group = line.groups.find((g) =>
          g.members.some((m) => m.personId === fx.persons.lead),
        );
        return { confirmer, group: group?.key ?? null };
      };
      await without(['head'], async () => {
        expect(await leadIs()).toEqual({
          confirmer: { personId: fx.persons.director, name: fx.names.director, hr: false },
          group: fx.persons.director,
        });
      });
      await without(['head', 'director'], async () => {
        expect(await leadIs()).toEqual({
          confirmer: { personId: null, name: null, hr: true },
          group: 'hr',
        });
      });
      expect((await leadIs()).group).toBe(fx.persons.head);
    });
  });

  describe('scope', () => {
    it('shows a manager only their own line', async () => {
      const lead = await as(login.lead, (s) => myTeam(s, { periodId }));
      expect(lead.members.map((m) => m.fullName)).toEqual([
        fx.names.asha,
        fx.names.bala,
        fx.names.chetan,
      ]);
      expect(lead.below).toEqual([]);
      const head = await as(login.head, (s) => myTeam(s, { periodId }));
      expect(head.members.map((m) => m.fullName).sort()).toEqual(
        [fx.names.dev, fx.names.lead].sort(),
      );
      // The level below is visible as a group, not person by person.
      expect(head.below.map((g) => g.managerName)).toEqual([fx.names.lead]);
      // The lead cannot open the days of someone outside their team.
      await expect(
        as(login.lead, (s) => personDays(s, { periodId, personId: fx.persons.dev })),
      ).rejects.toThrow();
      await expect(
        as(login.lead, (s) => personDays(s, { periodId, personId: fx.persons.head })),
      ).rejects.toThrow();
    });

    it('refuses an employee and lets HR open anyone', async () => {
      await expect(as(login.asha, (s) => myTeam(s, { periodId }))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
      await expect(as(login.asha, (s) => lineOverview(s, { periodId }))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
      await expect(as(login.lead, (s) => lineOverview(s, { periodId }))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
      const days = await as(hr, (s) => personDays(s, { periodId, personId: fx.persons.dev }));
      expect(days.days.find((d) => d.date === DEV_ABSENT)?.status).toBe('absent');
    });
  });

  describe('the company’s day codes', () => {
    it('are shown on a person’s days once the company has saved them', async () => {
      await as(hr, (s) =>
        saveCodeSet(s, {
          effectiveFrom: '2026-01-01',
          codes: DEFAULT_DAY_CODES.map((c) =>
            c.situation === 'absent' ? { ...c, code: 'AB' } : c,
          ),
        }),
      );
      const shown = await as(hr, (s) => personDays(s, { periodId, personId: fx.persons.dev }));
      expect(shown.days.find((d) => d.date === DEV_ABSENT)?.code).toEqual({
        code: 'AB',
        name: 'Absent',
      });
    });
  });

  describe('what the manager sees', () => {
    it('lists the unexplained absence and the counts for each person', async () => {
      const team = await as(login.lead, (s) => myTeam(s, { periodId }));
      const asha = team.members.find((m) => m.personId === fx.persons.asha)!;
      expect(asha.issues).toEqual([expect.objectContaining({ kind: 'absence', date: ABSENT_DAY })]);
      expect(asha.summary).toMatchObject({ absent: 1, lateMarks: 0 });
      // A Sunday is a weekly off, 2 October is a holiday, the rest are worked days.
      expect(asha.summary.holidays).toBe(1);
      expect(asha.summary.weeklyOffs).toBeGreaterThan(3);
      const chetan = team.members.find((m) => m.personId === fx.persons.chetan)!;
      expect(chetan.joined).toBe(true);
      expect(team.canSign).toBe(true);
    });

    it('sends someone back to regularise and tells them', async () => {
      await as(login.lead, (s) =>
        sendBack(s, {
          periodId,
          personId: fx.persons.asha,
          note: 'Please regularise the 14th.',
          workDate: ABSENT_DAY,
        }),
      );
      const team = await as(login.lead, (s) => myTeam(s, { periodId }));
      expect(team.members.find((m) => m.personId === fx.persons.asha)!.sentBack).toBe(true);
      const mine = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.userId, login.asha.userId!));
      expect(mine.some((n) => n.eventKey === 'period_close.attendance.sent_back')).toBe(true);
      // Nobody sends their own days back.
      await expect(
        as(login.lead, (s) =>
          sendBack(s, { periodId, personId: fx.persons.lead, note: 'Please check.' }),
        ),
      ).rejects.toThrow();
    });

    it('lets the employee regularise it, which clears it for the manager', async () => {
      const reg = await as(login.asha, (s) =>
        requestRegularisation(
          s,
          {
            workDate: ABSENT_DAY,
            kind: 'missed_punch',
            requestedIn: ist(ABSENT_DAY, '09:00').toISOString(),
            requestedOut: ist(ABSENT_DAY, '18:00').toISOString(),
            reason: 'Forgot to punch, was on site.',
          },
          { now: NOW },
        ),
      );
      // Pending requests are listed until decided.
      let checks = await as(hr, (s) => preCloseChecks(s, { periodId }));
      expect(checks.checks.find((c) => c.key === 'requests_pending')!.count).toBe(1);
      await approve(login.lead, reg.id);
      const team = await as(login.lead, (s) => myTeam(s, { periodId }));
      expect(team.members.find((m) => m.personId === fx.persons.asha)!.issues).toEqual([]);
      checks = await as(hr, (s) => preCloseChecks(s, { periodId }));
      expect(checks.checks.find((c) => c.key === 'requests_pending')!.count).toBe(0);
    });
  });

  describe('sign-off in turn', () => {
    it('does not let a manager sign before the level below, nor an employee sign at all', async () => {
      await expect(as(login.head, (s) => signOff(s, { periodId }, { now: NOW }))).rejects.toThrow(
        'errors.periodClose.levelBelowOpen',
      );
      await expect(
        as(login.asha, (s) => signOff(s, { periodId }, { now: NOW })),
      ).rejects.toBeInstanceOf(AccessDeniedError);
    });

    it('confirms the lead’s team with a record of who, when and a fingerprint', async () => {
      const result = await as(login.lead, (s) => signOff(s, { periodId }, { now: NOW }));
      expect(result).toMatchObject({
        kind: 'manager',
        covered: 3,
        groupKey: fx.persons.lead,
        status: 'verification',
      });
      const rows = await db()
        .select()
        .from(periodCloseSignoffs)
        .where(eq(periodCloseSignoffs.periodId, periodId));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        signedBy: login.lead.userId,
        kind: 'manager',
        groupKey: fx.persons.lead,
      });
      const view = await as(hr, (s) => lineOverview(s, { periodId }));
      expect(view.groups.find((g) => g.key === fx.persons.lead)).toMatchObject({
        state: 'confirmed',
        confirmed: 3,
      });
      expect(view.groups.find((g) => g.key === fx.persons.head)!.state).toBe('ready');
      expect(view.stuckAt).toEqual([fx.persons.head]);
      // Nothing left to confirm for the lead.
      await expect(as(login.lead, (s) => signOff(s, { periodId }, { now: NOW }))).rejects.toThrow(
        'errors.periodClose.nothingToConfirm',
      );
    });

    it('makes exactly one person stale when their days change afterwards', async () => {
      // A late check-out is added to bala's day (a regularisation would do the same) and recomputed.
      await db()
        .insert(attendancePunches)
        .values({
          orgId: t.orgId,
          personId: fx.persons.bala,
          punchedAt: ist(CHANGE_DAY, '19:30'),
          direction: 'out',
          kind: 'office',
          source: 'system',
          idempotencyKey: `wpc:${CHANGE_DAY}:late-out`,
        });
      await as(hr, (s) =>
        recomputeForPeople(
          s,
          { personIds: [fx.persons.bala], from: CHANGE_DAY, to: CHANGE_DAY },
          { now: NOW },
        ),
      );
      const view = await as(hr, (s) => lineOverview(s, { periodId }));
      expect(view.totals).toMatchObject({ confirmed: 2, stale: 1 });
      const lead = view.groups.find((g) => g.key === fx.persons.lead)!;
      expect(lead.members.map((m) => [m.fullName, m.state])).toEqual([
        [fx.names.asha, 'confirmed'],
        [fx.names.bala, 'stale'],
        [fx.names.chetan, 'confirmed'],
      ]);
      expect(view.groups.find((g) => g.key === fx.persons.head)!.state).toBe('waiting');
      const checks = await as(hr, (s) => preCloseChecks(s, { periodId }));
      expect(
        checks.checks.find((c) => c.key === 'stale_signoffs')!.items.map((i) => i.personName),
      ).toEqual([fx.names.bala]);
      // The lead confirms only that person again.
      const again = await as(login.lead, (s) => signOff(s, { periodId }, { now: NOW }));
      expect(again.covered).toBe(1);
      expect((await db().select().from(periodCloseSignoffs)).length).toBe(2);
    });

    it('lets each manager confirm in turn and HR confirm on a manager’s behalf, with a reason', async () => {
      const head = await as(login.head, (s) => signOff(s, { periodId }, { now: NOW }));
      expect(head.covered).toBe(2);
      // The director is away: HR confirms the director's team (the head) for them, and must say why.
      await expect(
        as(hr, (s) => signOff(s, { periodId, groupKey: fx.persons.director }, { now: NOW })),
      ).rejects.toThrow('errors.periodClose.reasonLength');
      // Only HR may act for someone else.
      await expect(
        as(login.lead, (s) =>
          signOff(
            s,
            { periodId, groupKey: fx.persons.director, reason: 'Covering for them.' },
            { now: NOW },
          ),
        ),
      ).rejects.toBeInstanceOf(AccessDeniedError);
      const behalf = await as(hr, (s) =>
        signOff(
          s,
          { periodId, groupKey: fx.persons.director, reason: 'Director on leave.' },
          { now: NOW },
        ),
      );
      expect(behalf).toMatchObject({ kind: 'hr_on_behalf', covered: 1 });
      const [row] = await db()
        .select()
        .from(periodCloseSignoffs)
        .where(
          and(
            eq(periodCloseSignoffs.periodId, periodId),
            eq(periodCloseSignoffs.kind, 'hr_on_behalf'),
          ),
        );
      expect(row).toMatchObject({
        signedBy: hr.userId,
        reason: 'Director on leave.',
        groupKey: fx.persons.director,
      });
      // The top of the line falls to HR.
      const top = await as(hr, (s) => signOff(s, { periodId, groupKey: 'hr' }, { now: NOW }));
      expect(top).toMatchObject({ kind: 'hr', covered: 1, status: 'ready' });
    });
  });

  describe('overtime', () => {
    it('counts what the policy says, flags nothing without a limit and sends it to the reporting manager', async () => {
      const summary = await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
      // Asha and bala (the late check-out of 8 October) earn overtime that needs approval.
      expect(summary.submitted).toBe(2);
      const rows = await as(hr, (s) => listOvertime(s, { periodId }));
      const byName = (name: string) => rows.find((r) => r.personName === name)!;
      // Asha: 75 minutes over on one day, rounded down to a quarter of an hour.
      expect(byName(fx.names.asha)).toMatchObject({
        status: 'pending',
        rawMinutes: 75,
        countedMinutes: 75,
        requiresApproval: true,
      });
      // Bala: 20 minutes on 7 October are below the minimum; the late check-out on 8 October is 90.
      expect(byName(fx.names.bala)).toMatchObject({
        rawMinutes: 110,
        countedMinutes: 90,
        status: 'pending',
      });
      expect(byName(fx.names.bala).days.map((d) => [d.date, d.countedMinutes])).toEqual([
        [SHORT_OT_DAY, 0],
        [CHANGE_DAY, 90],
      ]);
      // The lead's grade does not earn overtime under the demo policy: shown, never counted.
      expect(byName(fx.names.lead)).toMatchObject({
        rawMinutes: 90,
        countedMinutes: 0,
        status: 'approved',
        requiresApproval: false,
      });
      expect(byName(fx.names.asha).days).toEqual([
        expect.objectContaining({ date: OT_DAY, rawMinutes: 75, countedMinutes: 75 }),
      ]);
      // Repeating changes nothing.
      const again = await as(hr, (s) => computePeriodOvertime(s, { periodId }, { now: NOW }));
      expect(again).toMatchObject({ created: 0, updated: 0, submitted: 0 });
    });

    it('is approved by the reporting manager, never by the person or the maker', async () => {
      const rows = await as(hr, (s) => listOvertime(s, { periodId, personId: fx.persons.asha }));
      const row = rows[0]!;
      const approval = await approvalOf(row.id);
      await expect(
        as(login.asha, (s) => approveRequest(s, approval.id, { comment: null }, { now: NOW })),
      ).rejects.toThrow();
      await approve(login.lead, row.id);
      const after = await as(hr, (s) => listOvertime(s, { periodId, personId: fx.persons.asha }));
      expect(after[0]).toMatchObject({ status: 'approved', countedMinutes: 75 });
      // Close waits for the rest: bala's overtime is still with the manager.
      const checks = await as(hr, (s) => preCloseChecks(s, { periodId }));
      expect(
        checks.checks.find((c) => c.key === 'overtime_pending')!.items.map((i) => i.personName),
      ).toEqual([fx.names.bala]);
      // What would stand in the way of switching overtime off: one to decide, one approved and unpaid.
      const open = await as(hr, (s) => openOvertime(s));
      const range = { from: TEST_PERIOD.from, to: TEST_PERIOD.to, count: 1 };
      expect(open).toHaveLength(2);
      expect(open).toEqual(
        expect.arrayContaining([
          { kind: 'undecided', ...range },
          { kind: 'unpaid', ...range },
        ]),
      );
      await expect(as(hr, (s) => proposeOvertimeSetting(s, { notUsed: true }))).rejects.toThrow(
        'errors.company.overtimeOpen',
      );
      const balaRow = (
        await as(hr, (s) => listOvertime(s, { periodId, personId: fx.persons.bala }))
      )[0]!;
      await approve(login.lead, balaRow.id);
    });
  });

  describe('closing', () => {
    it('lists what is left in plain terms and refuses to prepare while any remains', async () => {
      const checks = await as(hr, (s) => preCloseChecks(s, { periodId }));
      expect(checks.status).toBe('ready');
      expect(checks.canPrepare).toBe(false);
      const byKey = Object.fromEntries(checks.checks.map((c) => [c.key, c]));
      expect(byKey.absences_unresolved!.items).toEqual([
        expect.objectContaining({ personName: fx.names.dev, date: DEV_ABSENT }),
      ]);
      expect(byKey.levels_unsigned!.count).toBe(0);
      expect(byKey.joined_or_left!.items).toEqual([
        expect.objectContaining({
          personName: fx.names.chetan,
          kind: 'joined',
          date: '2026-10-12',
        }),
      ]);
      await expect(as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }))).rejects.toThrow(
        'errors.periodClose.checksFailed',
      );
    });

    it('converts the remaining absences to loss of pay in one action', async () => {
      const result = await as(hr, (s) =>
        convertRemainingAbsences(s, { periodId, reason: 'Absent without leave.' }, { now: NOW }),
      );
      expect(result).toEqual({ converted: 1, failed: 0 });
      const checks = await as(hr, (s) => preCloseChecks(s, { periodId }));
      expect(checks.canPrepare).toBe(true);
      expect(checks.blocking).toBe(0);
    });

    it('is prepared by one person and approved by another: the maker cannot approve', async () => {
      const request = await as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }));
      expect(request).toMatchObject({ kind: 'close', status: 'pending' });
      await expect(approve(hr, request.id)).rejects.toThrow();
      // Prepared twice: refused.
      await expect(as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }))).rejects.toThrow(
        'errors.periodClose.alreadyPrepared',
      );
      await approve(admin, request.id);
      const [period] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
      );
      expect(period).toMatchObject({ status: 'closed', currentVersion: 1, closedBy: admin.userId });
      const entries = await db().select().from(auditLog).where(eq(auditLog.entityId, periodId));
      expect(entries.map((e) => e.action)).toEqual(
        expect.arrayContaining(['period_close.period.closed', 'period_close.period.status']),
      );
    });
  });

  describe('the lock', () => {
    it('refuses a correction and a leave request inside the closed period', async () => {
      await expect(
        as(login.bala, (s) =>
          requestRegularisation(
            s,
            { workDate: '2026-10-09', kind: 'wfh', reason: 'Worked from home that day.' },
            { now: NOW },
          ),
        ),
      ).rejects.toThrow('errors.attendance.periodClosed');
      const types = await as(hr, (s) => listLeaveTypes(s, { asOf: '2026-10-23' }));
      const casual = types.find((x) => x.code === 'CL')!;
      await expect(
        as(login.bala, (s) =>
          applyForLeave(
            s,
            {
              leaveTypeId: casual.id,
              fromDate: '2026-10-23',
              toDate: '2026-10-23',
              startPortion: 'full',
              endPortion: 'full',
              reason: 'Family function.',
            },
            { now: NOW },
          ),
        ),
      ).rejects.toThrow('errors.leave.periodClosed');
    });

    it('never recomputes a closed day, even when its inputs change', async () => {
      await db()
        .insert(attendancePunches)
        .values({
          orgId: t.orgId,
          personId: fx.persons.bala,
          punchedAt: ist('2026-10-09', '22:00'),
          direction: 'out',
          kind: 'office',
          source: 'system',
          idempotencyKey: 'wpc:2026-10-09:late-out',
        });
      const summary = await as(hr, (s) =>
        recomputeForPeople(
          s,
          { personIds: [fx.persons.bala], from: '2026-10-09', to: '2026-10-09' },
          { now: NOW },
        ),
      );
      expect(summary.written).toBe(0);
      expect(summary.skipped).toBe(1);
    });

    it('does not lock anyone outside the closed period', async () => {
      // 26 October onwards is the next period: a correction there is allowed (here: refused only by its own rules).
      await expect(
        as(login.bala, (s) =>
          requestRegularisation(
            s,
            { workDate: '2026-10-27', kind: 'wfh', reason: 'Worked from home that day.' },
            { now: NOW },
          ),
        ),
      ).resolves.toBeDefined();
    });
  });

  describe('payable days', () => {
    it('hands payroll exact figures per person, including a joiner, loss of pay and approved overtime', async () => {
      const result = await as(payroll, (s) => payableDays(s, { periodId }));
      expect(result).toMatchObject({
        version: 1,
        period: { from: '2026-09-26', to: '2026-10-25', status: 'closed' },
      });
      expect(result.people).toHaveLength(7);
      const by = (name: string) => result.people.find((x) => x.personName === name)!;
      const asha = by(fx.names.asha);
      expect(asha).toMatchObject({
        daysInPeriod: '30',
        daysEmployed: '30',
        lopDays: '0',
        paidDays: '30',
        overtimeMinutes: 75,
        joinedInPeriod: false,
      });
      expect(asha.timeInput).toEqual({
        lopDays: '0',
        workingDays: { inPeriod: asha.workingDaysInPeriod, employed: asha.workingDaysEmployed },
        lateLop: [],
      });
      // 12 to 25 October: 14 days employed of 30.
      const chetan = by(fx.names.chetan);
      expect(chetan).toMatchObject({
        daysInPeriod: '30',
        daysEmployed: '14',
        paidDays: '14',
        joinedInPeriod: true,
        employedFrom: '2026-10-12',
      });
      expect(Number(chetan.workingDaysEmployed)).toBeLessThan(Number(chetan.workingDaysInPeriod));
      // The converted absence is one day of loss of pay.
      const dev = by(fx.names.dev);
      expect(dev).toMatchObject({
        lopDays: '1',
        paidDays: '29',
        milli: expect.objectContaining({ lop: 1000 }),
      });
      expect(dev.timeInput.lopDays).toBe('1');
      // Rule versions used are recorded (attendance policy, overtime policy).
      expect(asha.ruleVersionIds).toEqual(
        expect.arrayContaining(['attendance_policy:demo:1', 'overtime_policy:demo:1']),
      );
      // The lead's raw overtime was not counted.
      expect(by(fx.names.lead).overtimeMinutes).toBe(0);
    });

    it('is out of reach for people who may not read it, and of people out of scope', async () => {
      await expect(as(login.lead, (s) => payableDays(s, { periodId }))).rejects.toBeInstanceOf(
        AccessDeniedError,
      );
      const only = await as(payroll, (s) =>
        payableDays(s, { periodId, personIds: [fx.persons.dev] }),
      );
      expect(only.people.map((x) => x.personName)).toEqual([fx.names.dev]);
    });
  });

  describe('corrections after close', () => {
    it('arrive as a reversal and as late loss of pay dated in the open period', async () => {
      // Reverse the loss of pay of dev's absence (leave's register: dated today, in the next period).
      const lop = await as(hr, (s) =>
        lossOfPay(s, { from: DEV_ABSENT, to: DEV_ABSENT, personIds: [fx.persons.dev] }),
      );
      await as(hr, (s) =>
        reverseLossOfPay(
          s,
          { entryId: lop.days[0]!.id, reason: 'Was on approved site work.' },
          { now: NOW },
        ),
      );
      // Loss of pay found late for asha's day in the closed period: raised by HR, approved by another.
      const adjustment = await as(hr, (s) =>
        requestLateLossOfPay(
          s,
          {
            personId: fx.persons.asha,
            workDate: '2026-10-07',
            milliDays: 1000,
            reason: 'Found absent in the audit.',
          },
          { now: NOW },
        ),
      );
      await expect(approve(hr, adjustment.id)).rejects.toThrow();
      await approve(admin, adjustment.id);
      const list = await as(hr, (s) => listAdjustments(s, { personId: fx.persons.asha }));
      expect(list[0]).toMatchObject({
        status: 'approved',
        effectiveOn: TODAY,
        periodFrom: '2026-09-26',
      });
      // A day that is not in a closed period is for leave's own conversion, not here.
      await expect(
        as(hr, (s) =>
          requestLateLossOfPay(
            s,
            {
              personId: fx.persons.asha,
              workDate: '2026-10-29',
              milliDays: 1000,
              reason: 'Not a closed day.',
            },
            { now: NOW },
          ),
        ),
      ).rejects.toThrow('errors.periodClose.dayNotClosed');

      const [next] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: TODAY, to: TODAY }),
      );
      expect(next).toMatchObject({ fromDate: '2026-10-26', toDate: '2026-11-25', status: 'open' });
      const preview = await as(payroll, (s) =>
        previewPayableDays(s, { periodId: next!.id }, { now: NOW }),
      );
      const asha = preview.people.find((x) => x.personName === fx.names.asha)!;
      expect(asha.lateLop).toEqual([
        expect.objectContaining({ periodFrom: '2026-09-26', days: '1' }),
      ]);
      expect(asha.timeInput.lateLop).toEqual([{ periodFrom: '2026-09-26', days: '1' }]);
      const dev = preview.people.find((x) => x.personName === fx.names.dev)!;
      expect(dev.earlierReversals).toEqual([
        expect.objectContaining({
          periodFrom: '2026-09-26',
          days: '1',
          originalWorkDate: DEV_ABSENT,
        }),
      ]);
      expect(dev.lopDays).toBe('0');
      // The closed period is unchanged.
      const closed = await as(payroll, (s) => payableDays(s, { periodId }));
      expect(closed.people.find((x) => x.personName === fx.names.dev)!.lopDays).toBe('1');
    });
  });

  describe('reopening', () => {
    it('needs a reason and a second person, then releases the days and closes again as a new version', async () => {
      await expect(
        as(hr, (s) => requestReopen(s, { periodId, reason: 'x' }, { now: NOW })),
      ).rejects.toThrow('errors.periodClose.reasonLength');
      const request = await as(hr, (s) =>
        requestReopen(
          s,
          { periodId, reason: 'A site punch was missed for the whole team.' },
          { now: NOW },
        ),
      );
      await expect(approve(hr, request.id)).rejects.toThrow();
      await approve(admin, request.id);
      const [reopened] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
      );
      expect(reopened).toMatchObject({ status: 'reopened', currentVersion: 1 });
      // The days are released at once.
      const summary = await as(hr, (s) =>
        recomputeForPeople(
          s,
          { personIds: [fx.persons.bala], from: '2026-10-09', to: '2026-10-09' },
          { now: NOW },
        ),
      );
      expect(summary.skipped).toBe(0);
      // The reversal of dev's loss of pay (made after the close, before the reopen) now belongs to this
      // period too: the absence is unexplained again, so the day is regularised before the second close.
      await addWorkedDay(db(), t.orgId, fx.persons.dev, DEV_ABSENT);
      await as(hr, (s) =>
        recomputeForPeople(
          s,
          { personIds: [fx.persons.dev], from: DEV_ABSENT, to: DEV_ABSENT },
          { now: NOW },
        ),
      );
      // Bala's 9 October day changed (the late out-punch is now counted), and dev's day: only they are stale.
      const view = await as(hr, (s) => lineOverview(s, { periodId }));
      expect(view.totals).toMatchObject({ stale: 2, confirmed: 5 });
      expect(
        view.groups
          .find((g) => g.key === fx.persons.lead)!
          .members.find((m) => m.fullName === fx.names.bala)!.state,
      ).toBe('stale');
      // The lead confirms again, the period is ready, and closes as version 2; version 1 stays.
      await as(login.lead, (s) => signOff(s, { periodId }, { now: NOW }));
      await as(login.head, (s) => signOff(s, { periodId }, { now: NOW }));
      const request2 = await as(hr, (s) => prepareClose(s, { periodId }, { now: NOW }));
      await approve(admin, request2.id);
      const [again] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: TEST_PERIOD.from, to: TEST_PERIOD.from }),
      );
      expect(again).toMatchObject({ status: 'closed', currentVersion: 2 });
      const v1 = await as(payroll, (s) => payableDays(s, { periodId, version: 1 }));
      const v2 = await as(payroll, (s) => payableDays(s, { periodId }));
      expect(v1.version).toBe(1);
      expect(v2.version).toBe(2);
      expect(
        v1.people.find((x) => x.personName === fx.names.bala)!.ruleVersionIds.length,
      ).toBeGreaterThan(0);
    });

    it('keeps snapshots immutable', async () => {
      await expect(
        db()
          .update(periodCloseSnapshots)
          .set({ personCount: 99 })
          .where(eq(periodCloseSnapshots.periodId, periodId)),
      ).rejects.toThrow();
      await expect(
        as(hr, (s) =>
          s.tx.delete(periodCloseSnapshots).where(eq(periodCloseSnapshots.periodId, periodId)),
        ),
      ).rejects.toThrow();
    });

    it('is refused once payroll has used the snapshot', async () => {
      await expect(
        as(login.lead, (s) => markSnapshotUsed(s, { periodId, reference: 'run-1' })),
      ).rejects.toBeInstanceOf(AccessDeniedError);
      await as(payroll, (s) => markSnapshotUsed(s, { periodId, reference: 'run-1' }, { now: NOW }));
      // Repeating the same reference is harmless.
      await as(payroll, (s) => markSnapshotUsed(s, { periodId, reference: 'run-1' }, { now: NOW }));
      await expect(
        as(hr, (s) =>
          requestReopen(s, { periodId, reason: 'One more correction is needed.' }, { now: NOW }),
        ),
      ).rejects.toThrow('errors.periodClose.snapshotUsed');
      const result = await as(payroll, (s) => payableDays(s, { periodId }));
      expect(result.usedBy.map((u) => u.reference)).toEqual(['run-1']);
    });
  });

  // Last: it switches overtime off for the whole company of this test's database.
  describe('a company that switches overtime off', () => {
    it('may do so once it is paid; then none is worked out, checked or published', async () => {
      expect(await as(hr, (s) => openOvertime(s))).toEqual([]);
      const before = await as(hr, (s) => listOvertime(s, { periodId }));
      const proposed = await as(hr, (s) => proposeOvertimeSetting(s, { notUsed: true }));
      await as(admin, (s) =>
        approveRequest(s, proposed.approvalRequestId, { comment: null }, { now: NOW }),
      );
      expect(await as(hr, (s) => overtimeNotUsed(s.tx, s.actor.orgId))).toBe(true);

      const [next] = await as(hr, (s) =>
        periodsFor(s, { legalEntityId: fx.entityId, from: '2026-10-26', to: '2026-10-26' }),
      );
      await expect(
        as(hr, (s) => computePeriodOvertime(s, { periodId: next!.id }, { now: NOW })),
      ).rejects.toThrow('errors.periodClose.overtimeSwitchedOff');
      const checks = await as(hr, (s) => preCloseChecks(s, { periodId: next!.id }));
      expect(checks.checks.map((c) => c.key)).not.toContain('overtime_pending');
      // What was worked out and paid before stays as it was.
      expect(await as(hr, (s) => listOvertime(s, { periodId }))).toEqual(before);

      const [base] = await db()
        .select({ id: ruleVersions.id })
        .from(ruleVersions)
        .where(eq(ruleVersions.versionKey, 'overtime_policy:demo:1'));
      const draft = await as(hr, (s) =>
        createDraft(s, {
          mode: 'new_effective',
          baseVersionId: base!.id,
          effectiveFrom: '2027-04-01',
        }),
      );
      await expect(as(hr, (s) => submitDraft(s, draft.id))).rejects.toThrow(
        'errors.rules.overtimeSwitchedOff',
      );
    });
  });
});
