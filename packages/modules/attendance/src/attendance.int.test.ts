import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceDailyRecords,
  attendanceHolidayClaims,
  attendancePunches,
  attendanceRegularisations,
  attendanceRosterAssignments,
  auditLog,
} from '@solarhr/db';
import { approveRequest, withScope, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  assignRoster,
  dailyRecords,
  dayDetail,
  exportHolidayWorkClaims,
  holidayWorkClaims,
  listRegularisations,
  listRoster,
  myMonth,
  punch,
  recomputeForPeople,
  registerHolidayProvider,
  registerLeaveProvider,
  registerPeriodLock,
  requestRegularisation,
  resetSeams,
  runAutoCheckoutSweep,
  runNightlyRecompute,
  teamGrid,
  zonedMs,
  listShifts,
} from './index';
import { grantRole, seedAttendanceForTest } from './testing';

/*
 * Database tests: idempotent and append-only punches, the day record a punch makes, grace and
 * late marking by the policy pack, regularisation through approval (maker cannot approve), the
 * automatic check-out job, roster overlaps, scope (self, team, all), holiday-work claims and the
 * period-lock seam. People are the invented demo staff; times are fixed instants.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));
let keyCounter = 0;
const key = () => `test-key-${String(++keyCounter).padStart(6, '0')}`;

describe.skipIf(!gate.available)('attendance (database)', () => {
  let t: SeededTestDatabase;
  let sameer: Actor; // employee, seat POS-0005, grade L4, reports to Farhan
  let farhan: Actor; // manager, seat POS-0004
  let kavita: Actor; // HR administrator
  let vikram: Actor; // payroll
  let sameerId: string;
  let lakshmiId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedAttendanceForTest(t);
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    kavita = await t.actor('hradmin');
    vikram = await grantRole(t, 'payroll', 'payroll');
    sameerId = t.id('person:POS-0005');
    lakshmiId = t.id('person:POS-0007');
    await grantRole(t, 'interviewer', 'employee');
  }, 180_000);
  afterAll(() => t?.drop());
  afterEach(() => resetSeams());

  const punchAs = (actor: Actor, at: Date, extra: Partial<Parameters<typeof punch>[1]> = {}) =>
    as(actor, (s) => punch(s, { idempotencyKey: key(), source: 'web', ...extra }, { now: at }));
  const recordOf = async (personId: string, date: string) => {
    const [row] = await t.client.db
      .select()
      .from(attendanceDailyRecords)
      .where(
        and(
          eq(attendanceDailyRecords.personId, personId),
          eq(attendanceDailyRecords.workDate, date),
        ),
      );
    return row;
  };

  describe('punching', () => {
    it('turns a punch in and out into a day record, marks lateness by the grade’s grace and explains it', async () => {
      const day = '2026-11-16'; // Monday
      const first = await punchAs(sameer, ist(day, '09:20'));
      expect(first.direction).toBe('in');
      const during = await recordOf(sameerId, day);
      expect(during?.flags).toContain('in_progress');
      const second = await punchAs(sameer, ist(day, '18:05'), { expect: 'out' });
      expect(second.direction).toBe('out');
      const record = await recordOf(sameerId, day);
      expect(record?.status).toBe('present');
      expect(record?.lateMinutes).toBe(20); // grace for grade L4 is 15 minutes in the demo pack
      expect(record?.flags).toContain('late');
      expect(record?.workedMinutes).toBe(7 * 60 + 45);
      const late = record!.explanation.find((step) => step.code === 'late')!;
      expect(late.versionIds).toEqual(['attendance_policy:demo:1']);
      expect(record!.versionIds).toContain('attendance_policy:demo:1');
    });

    it('a retry with the same key returns the first punch and adds nothing', async () => {
      const day = '2026-11-17';
      const k = key();
      const a = await as(sameer, (s) =>
        punch(s, { idempotencyKey: k, source: 'phone' }, { now: ist(day, '09:00') }),
      );
      const b = await as(sameer, (s) =>
        punch(s, { idempotencyKey: k, source: 'phone' }, { now: ist(day, '09:00:30'.slice(0, 5)) }),
      );
      expect(b.duplicate).toBe(true);
      expect(b.punchId).toBe(a.punchId);
      const rows = await t.client.db
        .select()
        .from(attendancePunches)
        .where(
          and(eq(attendancePunches.personId, sameerId), eq(attendancePunches.idempotencyKey, k)),
        );
      expect(rows).toHaveLength(1);
    });

    it('refuses a punch when the screen was stale about the direction', async () => {
      await expect(
        punchAs(sameer, ist('2026-11-17', '09:01'), { expect: 'in' }),
      ).rejects.toMatchObject({
        code: 'errors.attendance.stateChanged',
      });
    });

    it('keeps the server time and the client’s own clock side by side', async () => {
      const day = '2026-11-17';
      const result = await punchAs(sameer, ist(day, '12:00'), {
        clientTime: ist(day, '11:40').toISOString(),
      });
      const [row] = await t.client.db
        .select()
        .from(attendancePunches)
        .where(eq(attendancePunches.id, result.punchId));
      expect(row!.punchedAt.toISOString()).toBe(ist(day, '12:00').toISOString());
      expect(row!.clientTime?.toISOString()).toBe(ist(day, '11:40').toISOString());
    });

    it('never overwrites or deletes a punch, for the owner or the application role', async () => {
      const [row] = await t.client.db.select().from(attendancePunches).limit(1);
      await expect(
        t.client.db
          .update(attendancePunches)
          .set({ direction: 'out' })
          .where(eq(attendancePunches.id, row!.id)),
      ).rejects.toThrow();
      await expect(
        t.client.db.delete(attendancePunches).where(eq(attendancePunches.id, row!.id)),
      ).rejects.toThrow();
      await expect(
        as(sameer, (s) => s.tx.execute(sql`update attendance_punches set direction = 'out'`)),
      ).rejects.toThrow();
      await expect(
        as(sameer, (s) => s.tx.execute(sql`delete from attendance_punches`)),
      ).rejects.toThrow();
    });

    it('writes an audit row for a punch without location or photo data', async () => {
      const rows = await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'attendance.punch'));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        const text = JSON.stringify(row, (_key, value) =>
          typeof value === 'bigint' ? value.toString() : value,
        );
        expect(text).not.toMatch(/lat|lng|selfie|position|accuracy/i);
      }
    });

    it('a work-from-home check-in gives a work-from-home day, and the check-out follows its kind', async () => {
      const day = '2026-11-04';
      await punchAs(sameer, ist(day, '09:00'), { kind: 'wfh' });
      const out = await punchAs(sameer, ist(day, '18:00'));
      expect(out.kind).toBe('wfh');
      const record = await recordOf(sameerId, day);
      expect(record?.status).toBe('work_from_home');
      expect(record?.workedMinutes).toBe(8 * 60);
    });

    it('refuses a login that has no punch permission or no person', async () => {
      await expect(
        punchAs(await t.actor('candidate'), ist('2026-11-17', '09:00')),
      ).rejects.toThrow();
    });
  });

  describe('regularisation', () => {
    const day = '2026-11-18'; // Wednesday

    it('a missed check-in is corrected through the manager’s approval, and the maker cannot approve', async () => {
      // The employee forgot to punch in at the gate; the evening press is recorded as a check-in.
      const evening = await punchAs(sameer, ist(day, '18:00'));
      expect(evening.direction).toBe('in');
      const before = await recordOf(sameerId, day);
      expect(before?.flags).toContain('in_progress');

      const request = await as(sameer, (s) =>
        requestRegularisation(
          s,
          {
            workDate: day,
            kind: 'missed_punch',
            requestedIn: ist(day, '09:05').toISOString(),
            requestedOut: ist(day, '18:01').toISOString(),
            reason: 'Forgot to punch in at the gate',
          },
          { now: ist('2026-11-19', '10:00') },
        ),
      );
      expect(request.status).toBe('pending');
      const [approval] = await t.client.db
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.entityType, 'attendance.regularisation'),
            eq(approvalRequests.entityId, request.id),
          ),
        );
      expect(approval).toBeTruthy();
      expect(approval!.makerId).toBe(sameer.userId);

      // Only one open request per day.
      await expect(
        as(sameer, (s) =>
          requestRegularisation(
            s,
            { workDate: day, kind: 'wfh', reason: 'Another request' },
            { now: ist('2026-11-19', '10:01') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.alreadyPending' });

      // The maker cannot decide it; neither can someone who is not an assigned approver.
      await expect(as(sameer, (s) => approveRequest(s, approval!.id))).rejects.toThrow();

      // The reporting manager (Farhan) decides.
      await as(farhan, (s) =>
        approveRequest(s, approval!.id, { comment: null }, { now: ist('2026-11-19', '11:00') }),
      );
      const after = await recordOf(sameerId, day);
      expect(after?.status).toBe('present');
      expect(after?.flags).toContain('regularised');
      expect(after?.workedMinutes).toBe(7 * 60 + 56);
      const [saved] = await t.client.db
        .select()
        .from(attendanceRegularisations)
        .where(eq(attendanceRegularisations.id, request.id));
      expect(saved?.status).toBe('approved');
      const added = await t.client.db
        .select()
        .from(attendancePunches)
        .where(
          and(
            eq(attendancePunches.personId, sameerId),
            eq(attendancePunches.source, 'regularisation'),
          ),
        );
      expect(added.map((p) => p.idempotencyKey)).toContain(`reg:${request.id}:in`);
    });

    it('a whole-day work-from-home request adds a marker and the day shows work from home', async () => {
      const wfhDay = '2026-11-12';
      const request = await as(sameer, (s) =>
        requestRegularisation(
          s,
          { workDate: wfhDay, kind: 'wfh', reason: 'Worked from home, no network at the gate' },
          { now: ist('2026-11-19', '10:00') },
        ),
      );
      const [approval] = await t.client.db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, request.id));
      await as(farhan, (s) =>
        approveRequest(s, approval!.id, {}, { now: ist('2026-11-19', '11:00') }),
      );
      const record = await recordOf(sameerId, wfhDay);
      expect(record?.status).toBe('work_from_home');
    });

    it('refuses a date in the future, one outside the window and a short reason', async () => {
      const now = ist('2026-11-19', '10:00');
      await expect(
        as(sameer, (s) =>
          requestRegularisation(
            s,
            { workDate: '2026-11-25', kind: 'wfh', reason: 'Tomorrow maybe' },
            { now },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.badDate' });
      await expect(
        as(sameer, (s) =>
          requestRegularisation(
            s,
            { workDate: '2026-09-01', kind: 'wfh', reason: 'Long ago, really' },
            { now },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.outsideWindow' });
      await expect(
        as(sameer, (s) =>
          requestRegularisation(s, { workDate: '2026-11-13', kind: 'wfh', reason: 'no' }, { now }),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.reasonLength' });
    });

    it('lists requests in scope with the approval to open', async () => {
      const mine = await as(sameer, (s) => listRegularisations(s));
      expect(mine.length).toBeGreaterThanOrEqual(2);
      expect(mine.every((row) => row.personId === sameerId)).toBe(true);
      expect(mine.some((row) => row.approvalRequestId !== null)).toBe(true);
      const team = await as(farhan, (s) => listRegularisations(s));
      expect(team.length).toBeGreaterThanOrEqual(2);
    });
  });

  describe('automatic check-out', () => {
    it('the worker adds the system check-out at the shift end once the policy delay has passed, and is idempotent', async () => {
      const day = '2026-11-13'; // Friday
      await punchAs(sameer, ist(day, '09:00'));
      const open = await recordOf(sameerId, day);
      expect(open?.autoCheckoutAt?.toISOString()).toBe(ist(day, '19:00').toISOString());
      // Before the delay: nothing to do.
      expect((await runAutoCheckoutSweep(t.client.db, { now: ist(day, '18:30') })).closed).toBe(0);
      const swept = await runAutoCheckoutSweep(t.client.db, { now: ist(day, '19:05') });
      expect(swept.closed).toBe(1);
      const closed = await recordOf(sameerId, day);
      expect(closed?.status).toBe('present');
      expect(closed?.flags).toContain('auto_checkout');
      expect(closed?.lastOutAt?.toISOString()).toBe(ist(day, '18:00').toISOString());
      expect(closed?.autoCheckoutAt).toBeNull();
      const again = await runAutoCheckoutSweep(t.client.db, { now: ist(day, '19:10') });
      expect(again.closed).toBe(0);
      const system = await t.client.db
        .select()
        .from(attendancePunches)
        .where(
          and(eq(attendancePunches.personId, sameerId), eq(attendancePunches.source, 'system')),
        );
      expect(system).toHaveLength(1);
    });
  });

  describe('recomputing', () => {
    it('is idempotent: a second run changes nothing', async () => {
      const first = await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [sameerId], from: '2026-11-09', to: '2026-11-18' },
          { now: ist('2026-11-19', '09:00') },
        ),
      );
      const second = await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [sameerId], from: '2026-11-09', to: '2026-11-18' },
          { now: ist('2026-11-19', '09:00') },
        ),
      );
      expect(second.written).toBe(0);
      expect(second.unchanged).toBeGreaterThan(0);
      expect(first.written + first.unchanged).toBe(second.unchanged);
    });

    it('finishes days nobody punched: absent on a working day, weekly off on Sunday', async () => {
      await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [sameerId], from: '2026-11-08', to: '2026-11-11' },
          { now: ist('2026-11-19', '09:00') },
        ),
      );
      expect((await recordOf(sameerId, '2026-11-08'))?.status).toBe('weekly_off'); // Sunday
      expect((await recordOf(sameerId, '2026-11-09'))?.status).toBe('absent');
    });

    it('the nightly job brings recent days up to date for everyone and reports counts only', async () => {
      const result = await runNightlyRecompute(t.client.db, {
        now: ist('2026-11-19', '23:30'),
        days: 2,
      });
      expect(result.people).toBeGreaterThan(5);
      expect(result.errors).toBe(0);
      expect(await recordOf(lakshmiId, '2026-11-19')).toBeTruthy();
    });
  });

  describe('roster', () => {
    it('refuses overlapping assignments for one target, in the service and in the database', async () => {
      const shifts = await as(kavita, (s) => listShifts(s));
      const gen = shifts.find((x) => x.code === 'GEN')!;
      const roster = await as(kavita, (s) => listRoster(s));
      const base = roster.find((r) => r.targetType === 'default')!;
      await expect(
        as(kavita, (s) =>
          assignRoster(s, {
            targetType: 'default',
            targetId: null,
            shiftId: gen.id,
            weekPatternId: base.weekPatternId,
            effectiveFrom: '2026-11-01',
          }),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.rosterOverlap' });
      await expect(
        t.client.db.insert(attendanceRosterAssignments).values({
          orgId: t.orgId,
          targetType: 'default',
          targetId: null,
          shiftId: gen.id,
          weekPatternId: base.weekPatternId,
          effectiveFrom: '2026-12-01',
        }),
      ).rejects.toThrow();
    });

    it('a person assignment takes precedence over the default, from its date, and recomputes the days', async () => {
      const shifts = await as(kavita, (s) => listShifts(s));
      const night = shifts.find((x) => x.code === 'NGT')!;
      const roster = await as(kavita, (s) => listRoster(s));
      const base = roster.find((r) => r.targetType === 'default')!;
      await as(kavita, (s) =>
        assignRoster(
          s,
          {
            targetType: 'person',
            targetId: lakshmiId,
            shiftId: night.id,
            weekPatternId: base.weekPatternId,
            effectiveFrom: '2026-11-19',
          },
          { recompute: false },
        ),
      );
      await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [lakshmiId], from: '2026-11-18', to: '2026-11-19' },
          { now: ist('2026-11-20', '09:00') },
        ),
      );
      expect((await recordOf(lakshmiId, '2026-11-18'))?.shiftCode).toBe('GEN');
      expect((await recordOf(lakshmiId, '2026-11-19'))?.shiftCode).toBe('NGT');
    });
  });

  describe('holiday work on a weekly off', () => {
    const sunday = '2026-11-15';

    it('raises a claim for the grade’s policy outcome, decided by the manager; the employee cannot approve', async () => {
      await punchAs(sameer, ist(sunday, '10:00'));
      await punchAs(sameer, ist(sunday, '15:00'));
      const record = await recordOf(sameerId, sunday);
      expect(record?.status).toBe('weekly_off');
      expect(record?.flags).toContain('worked_on_weekly_off');
      const claims = await as(sameer, (s) => holidayWorkClaims(s, { from: sunday, to: sunday }));
      expect(claims).toHaveLength(1);
      expect(claims[0]).toMatchObject({
        status: 'pending',
        outcome: 'comp_off',
        dayKind: 'weekly_off',
      });
      const [approval] = await t.client.db
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, claims[0]!.id));
      await expect(as(sameer, (s) => approveRequest(s, approval!.id))).rejects.toThrow();
      await as(farhan, (s) =>
        approveRequest(s, approval!.id, {}, { now: ist('2026-11-16', '10:00') }),
      );
      const [decided] = await t.client.db
        .select()
        .from(attendanceHolidayClaims)
        .where(eq(attendanceHolidayClaims.id, claims[0]!.id));
      expect(decided?.status).toBe('approved');
    });

    it('does not raise a second claim for the same day and exports approved claims for leave and payroll', async () => {
      await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [sameerId], from: sunday, to: sunday },
          { now: ist('2026-11-16', '10:00') },
        ),
      );
      const all = await t.client.db
        .select()
        .from(attendanceHolidayClaims)
        .where(eq(attendanceHolidayClaims.personId, sameerId));
      expect(all).toHaveLength(1);
      const exported = await as(vikram, (s) =>
        exportHolidayWorkClaims(s, { from: '2026-11-01', to: '2026-11-30' }),
      );
      expect(exported.compOffCredits).toHaveLength(1);
      expect(exported.compOffCredits[0]).toMatchObject({ personId: sameerId, workDate: sunday });
      expect(exported.extraPayItems).toHaveLength(0);
      await expect(
        as(sameer, (s) => exportHolidayWorkClaims(s, { from: '2026-11-01', to: '2026-11-30' })),
      ).rejects.toThrow();
    });
  });

  describe('scope', () => {
    it('self sees only their own days; team sees reports; all sees everyone', async () => {
      const range = { from: '2026-11-01', to: '2026-11-30' };
      const ids = [sameerId, lakshmiId, t.id('person:POS-0004')];
      const own = await as(sameer, (s) => dailyRecords(s, { personIds: ids, ...range }));
      expect(new Set(own.map((r) => r.personId))).toEqual(new Set([sameerId]));
      const hr = await as(kavita, (s) => dailyRecords(s, { personIds: ids, ...range }));
      expect(new Set(hr.map((r) => r.personId)).size).toBeGreaterThanOrEqual(2);
      // Farhan has the manager role limited to his team: his reports, not himself or others.
      const team = await as(farhan, (s) =>
        dailyRecords(s, { personIds: [...ids, t.id('person:POS-0002')], ...range }),
      );
      const people = new Set(team.map((r) => r.personId));
      expect(people.has(sameerId)).toBe(true);
      expect(people.has(t.id('person:POS-0002'))).toBe(false);
    });

    it('the team view is for managers and wider, not for self-only roles', async () => {
      await expect(
        as(sameer, (s) =>
          teamGrid(
            s,
            { from: '2026-11-16', to: '2026-11-19' },
            { now: ist('2026-11-19', '12:00') },
          ),
        ),
      ).rejects.toThrow();
      const grid = await as(farhan, (s) =>
        teamGrid(s, { from: '2026-11-16', to: '2026-11-19' }, { now: ist('2026-11-19', '12:00') }),
      );
      expect(grid.people.map((p) => p.personId)).toContain(sameerId);
      expect(grid.people.map((p) => p.personId)).not.toContain(t.id('person:POS-0004'));
      expect(grid.days).toHaveLength(4);
      const row = grid.people.find((p) => p.personId === sameerId)!;
      expect(row.cells['2026-11-16']?.status).toBe('present');
    });

    it('a day sheet of someone out of scope is not found', async () => {
      await expect(
        as(sameer, (s) =>
          dayDetail(
            s,
            { personId: lakshmiId, date: '2026-11-16' },
            { now: ist('2026-11-19', '12:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: expect.stringContaining('') });
      const mine = await as(sameer, (s) =>
        dayDetail(
          s,
          { personId: sameerId, date: '2026-11-16' },
          { now: ist('2026-11-19', '12:00') },
        ),
      );
      expect(mine.punches.map((p) => p.direction)).toEqual(['in', 'out']);
      expect(mine.record?.explanation.length).toBeGreaterThan(0);
    });

    it('my month lists records with a summary', async () => {
      const month = await as(sameer, (s) =>
        myMonth(s, { month: '2026-11' }, { now: ist('2026-11-19', '12:00') }),
      );
      expect(month.summary.today).toBe('2026-11-19');
      expect(month.summary.counts.present).toBeGreaterThanOrEqual(2);
      expect(month.records.every((r) => r.personId === sameerId)).toBe(true);
    });
  });

  describe('holiday and leave seams', () => {
    it('without providers there are no holidays and no leave; registered providers change the days', async () => {
      const now = ist('2026-11-19', '09:00');
      const range = { personIds: [lakshmiId], from: '2026-11-10', to: '2026-11-11' };
      await as(kavita, (s) => recomputeForPeople(s, range, { now }));
      expect((await recordOf(lakshmiId, '2026-11-10'))?.status).toBe('absent');
      registerHolidayProvider(async (_s, query) => {
        expect(query.stateCode).toBeTruthy();
        return [{ date: '2026-11-10', label: 'Test festival' }];
      });
      registerLeaveProvider(async () => [
        { personId: lakshmiId, date: '2026-11-11', portion: 'full', label: 'Casual leave' },
      ]);
      await as(kavita, (s) => recomputeForPeople(s, range, { now }));
      const holiday = await recordOf(lakshmiId, '2026-11-10');
      expect(holiday?.status).toBe('holiday');
      expect(holiday?.holidayLabel).toBe('Test festival');
      expect((await recordOf(lakshmiId, '2026-11-11'))?.status).toBe('on_leave');
      resetSeams();
      await as(kavita, (s) => recomputeForPeople(s, range, { now }));
      expect((await recordOf(lakshmiId, '2026-11-10'))?.status).toBe('absent');
    });
  });

  describe('period lock seam', () => {
    it('refuses a punch, a request and a recompute for a closed day, and works again when reopened', async () => {
      registerPeriodLock(async () => true);
      await expect(punchAs(sameer, ist('2026-11-20', '09:00'))).rejects.toMatchObject({
        code: 'errors.attendance.periodClosed',
      });
      await expect(
        as(sameer, (s) =>
          requestRegularisation(
            s,
            { workDate: '2026-11-19', kind: 'wfh', reason: 'Closed period' },
            { now: ist('2026-11-20', '09:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.periodClosed' });
      const summary = await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [sameerId], from: '2026-11-16', to: '2026-11-19' },
          { now: ist('2026-11-20', '09:00') },
        ),
      );
      expect(summary.written).toBe(0);
      expect(summary.skipped).toBeGreaterThan(0);
      resetSeams();
      const ok = await punchAs(sameer, ist('2026-11-20', '09:00'));
      expect(ok.direction).toBe('in');
    });
  });
});
