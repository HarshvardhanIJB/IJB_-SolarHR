import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  auditLog,
  employments,
  notifications,
  periodClosePeriods,
  periodCloseSettings,
  periodCloseSnapshotPeople,
  periodCloseSnapshots,
  timesheetEntries,
  timesheetSettings,
  timesheetVersions,
  timesheetWeeks,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  NotFoundError,
  ValidationError,
  approveRequest,
  createDelegation,
  rejectRequest,
  revokeDelegation,
  sendBackRequest,
  withScope,
  withdrawRequest,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  recomputeForPeople,
  registerLeaveProvider,
  setClockOverride,
} from '@solarhr/module-attendance';
import { zonedMs } from '@solarhr/module-attendance/client';
import { registerLeaveSeams, setLeaveClockOverride } from '@solarhr/module-leave';
import {
  convertRemainingAbsences,
  periodsFor,
  prepareClose,
  requestReopen,
  setPeriodCloseClockOverride,
  signOff,
} from '@solarhr/module-period-close';
import { addWorkedDay } from '@solarhr/module-period-close/testing';
import {
  discardCorrection,
  dueTimesheetWeek,
  exportHours,
  getSettings,
  isAskedForTimesheet,
  myWeek,
  openWeek,
  productivity,
  runTimesheetReminders,
  saveSettings,
  saveWeek,
  setTimesheetsClockOverride,
  startCorrection,
  submitWeek,
  teamWeeks,
  waitingWeeks,
  type EntryInput,
  type WeekView,
} from './index';
import { oneLineEach } from './pure';
import {
  addEmployeeLogin,
  createTeamFixture,
  seedTimesheetsForTest,
  type TeamFixture,
} from './testing';

/*
 * Database tests of timesheets, told as one story with an invented team under a prefix of its own:
 * director, head, lead, asha, bala, chetan (joins mid-week) and dev under a vacant seat. Fixed
 * dates (Wednesday 28 October 2026, 10:00 in India) and pinned clocks.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));
const TODAY = '2026-10-28';
const NOW = ist(TODAY, '10:00');

const line = (date: string, minutes: number, projectCode = 'SITE-ALPHA'): EntryInput => ({
  date,
  projectCode,
  taskId: null,
  minutes,
  note: null,
});
const dayOf = (view: WeekView, date: string) => view.days.find((d) => d.date === date)!;
/** The database's own words for a refusal (drizzle wraps them), or 'allowed'. */
const refusal = async (work: Promise<unknown>): Promise<string> => {
  try {
    await work;
    return 'allowed';
  } catch (error) {
    return String((error as { cause?: Error }).cause?.message ?? (error as Error).message);
  }
};

const pause = () => new Promise((resolve) => setTimeout(resolve, 750));
const outcomeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'done' as const,
    (error: unknown) => error,
  );
/** Gates for a transaction that stops before it commits, until it is let go. */
function gatePair() {
  let release = () => {};
  let reached = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const arrived = new Promise<void>((resolve) => (reached = resolve));
  return { release, reached, held, arrived };
}

describe.skipIf(!gate.available)('timesheets (database)', () => {
  let t: SeededTestDatabase;
  let fx: TeamFixture;
  let hr: Actor;
  /** The director of the fixture, once given a login (also an HR administrator). */
  let top: Actor;
  const login = {} as Record<'head' | 'lead' | 'asha' | 'bala' | 'chetan' | 'dev', Actor>;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(db(), actor, work);
  const at = { now: NOW };

  const requestOf = async (weekId: string) => {
    const [row] = await db()
      .select({ id: approvalRequests.id, status: approvalRequests.status })
      .from(timesheetWeeks)
      .innerJoin(
        timesheetVersions,
        and(
          eq(timesheetVersions.weekId, timesheetWeeks.id),
          eq(timesheetVersions.version, timesheetWeeks.currentVersion),
        ),
      )
      .innerJoin(approvalRequests, eq(approvalRequests.id, timesheetVersions.approvalRequestId))
      .where(eq(timesheetWeeks.id, weekId));
    return row!;
  };
  const approve = async (actor: Actor, weekId: string) => {
    const request = await requestOf(weekId);
    await as(actor, (s) => approveRequest(s, request.id, { comment: null }, at));
  };
  const save = (who: Actor, weekOf: string, entries: EntryInput[]) =>
    as(who, (s) => saveWeek(s, { weekOf, entries, breaks: [] }, at));
  const submit = (who: Actor, weekOf: string) => as(who, (s) => submitWeek(s, { weekOf }, at));
  const week = (who: Actor, weekOf: string) => as(who, (s) => myWeek(s, { weekOf }, at));

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedTimesheetsForTest(t);
    registerLeaveSeams();
    setClockOverride(() => NOW);
    setTimesheetsClockOverride(() => NOW);
    fx = await createTeamFixture(db(), t.orgId, { prefix: 'WTS', joinerStart: '2026-10-14' });
    for (const key of ['head', 'lead'] as const) {
      login[key] = await addEmployeeLogin(t, {
        name: fx.names[key],
        personId: fx.persons[key],
        roleKey: 'hiring_manager',
      });
    }
    for (const key of ['asha', 'bala', 'chetan', 'dev'] as const) {
      login[key] = await addEmployeeLogin(t, { name: fx.names[key], personId: fx.persons[key] });
    }
    hr = await t.actor('hradmin');
  }, 180_000);

  afterAll(async () => {
    setClockOverride(null);
    setTimesheetsClockOverride(null);
    registerLeaveSeams();
    await t?.drop();
  });

  it('asks nobody until the setting names them', async () => {
    await expect(week(login.asha, TODAY)).rejects.toThrow(NotFoundError);
    const settings = await as(hr, (s) => getSettings(s));
    await expect(as(login.lead, (s) => getSettings(s))).rejects.toThrow(AccessDeniedError);
    await as(hr, (s) =>
      saveSettings(s, {
        weekStartDay: settings.weekStartDay,
        maxDayMinutes: settings.maxDayMinutes,
        toleranceMinutes: 30,
        remindAfterDays: settings.remindAfterDays,
        remindApproverAfterDays: settings.remindApproverAfterDays,
        fillers: [...settings.fillers, { kind: 'department', targetId: fx.departmentId }],
      }),
    );
    const startOn = async (weekStartDay: number) => {
      const now = await as(hr, (s) => getSettings(s));
      await as(hr, (s) =>
        saveSettings(s, {
          weekStartDay,
          maxDayMinutes: now.maxDayMinutes,
          toleranceMinutes: now.toleranceMinutes,
          remindAfterDays: now.remindAfterDays,
          remindApproverAfterDays: now.remindApproverAfterDays,
          fillers: now.fillers,
        }),
      );
    };
    await startOn(6);
    expect((await week(login.asha, TODAY)).from).toBe('2026-10-24');
    await startOn(1);

    const mine = await week(login.asha, TODAY);
    expect(mine).toMatchObject({ from: '2026-10-26', to: '2026-11-01', status: 'not_started' });
    expect(dayOf(mine, '2026-10-27').availableMinutes).toBeGreaterThan(0);
    expect(dayOf(mine, '2026-11-01')).toMatchObject({ kind: 'weekly_off', availableMinutes: 0 });
    // Days to come cannot be filled.
    expect(dayOf(mine, '2026-10-29').editable).toBe(false);
    await expect(save(login.asha, TODAY, [line('2026-10-29', 60)])).rejects.toThrow(
      ValidationError,
    );

    // A first save under way holds the grid: the change of start day waits, then finds a week.
    const { release, reached, held, arrived } = gatePair();
    const writing = as(login.dev, async (s) => {
      await saveWeek(s, { weekOf: TODAY, entries: [line('2026-10-26', 30)], breaks: [] }, at);
      reached();
      await held;
    });
    await Promise.race([arrived, writing]);
    let settled = false;
    const change = outcomeOf(startOn(6)).finally(() => (settled = true));
    await pause();
    expect(settled).toBe(false);
    release();
    await writing;
    expect(await change).toBeInstanceOf(ValidationError);
  });

  it('takes holidays and leave as they are, and a joiner from the day they join', async () => {
    const holiday = await week(login.asha, '2026-10-02');
    expect(dayOf(holiday, '2026-10-02')).toMatchObject({ kind: 'holiday', availableMinutes: 0 });

    registerLeaveProvider(async () => [
      { personId: fx.persons.asha, date: '2026-10-27', portion: 'first_half', label: 'Casual' },
    ]);
    const half = await week(login.asha, TODAY);
    expect(dayOf(half, '2026-10-27').kind).toBe('half_leave');
    expect(dayOf(half, '2026-10-27').availableMinutes).toBe(
      Math.floor(dayOf(half, '2026-10-26').availableMinutes / 2),
    );
    registerLeaveSeams();

    const joiner = await week(login.chetan, '2026-10-12');
    expect(dayOf(joiner, '2026-10-13')).toMatchObject({ kind: 'not_employed', editable: false });
    expect(dayOf(joiner, '2026-10-14').editable).toBe(true);
    await expect(save(login.chetan, '2026-10-12', [line('2026-10-13', 60)])).rejects.toThrow(
      ValidationError,
    );
  });

  it('refuses a project that is not there and a day longer than the maximum', async () => {
    await expect(save(login.asha, TODAY, [line('2026-10-26', 60, 'NOPE')])).rejects.toThrow(
      ValidationError,
    );
    await expect(
      save(login.asha, TODAY, [line('2026-10-26', 600), line('2026-10-26', 600, 'SITE-BETA')]),
    ).rejects.toThrow(ValidationError);
  });

  it('shows attendance beside the hours and flags a difference without blocking it', async () => {
    await addWorkedDay(db(), t.orgId, fx.persons.asha, '2026-10-19', '09:00', '18:00');
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: [fx.persons.asha], from: '2026-10-19', to: '2026-10-19' },
        at,
      ),
    );
    const short = await save(login.asha, '2026-10-19', [line('2026-10-19', 120)]);
    const worked = dayOf(short, '2026-10-19').workedMinutes!;
    expect(worked).toBeGreaterThan(400);
    expect(dayOf(short, '2026-10-19').check).toBe('less');
    const full = await save(login.asha, '2026-10-19', [
      line('2026-10-19', worked),
      line('2026-10-20', 480, 'SITE-BETA'),
    ]);
    expect(dayOf(full, '2026-10-19').check).toBe('within');
    expect(full.canSubmit).toBe(true);
  });

  it('goes to the reporting manager, comes back with a reason and locks once approved', async () => {
    const sent = await submit(login.asha, '2026-10-19');
    expect(sent.status).toBe('submitted');
    await expect(save(login.asha, '2026-10-19', [])).rejects.toThrow(ConflictError);

    const waiting = await as(login.lead, (s) => waitingWeeks(s));
    expect(waiting.map((w) => w.personName)).toEqual([fx.names.asha]);
    expect(await as(login.head, (s) => waitingWeeks(s))).toEqual([]);
    // A colleague cannot open it; the maker cannot decide it.
    await expect(as(login.bala, (s) => openWeek(s, { id: sent.weekId! }, at))).rejects.toThrow(
      NotFoundError,
    );
    await expect(approve(login.asha, sent.weekId!)).rejects.toThrow(AccessDeniedError);

    const request = await requestOf(sent.weekId!);
    await as(login.lead, (s) =>
      sendBackRequest(s, request.id, { comment: 'Add the site visit' }, at),
    );
    const back = await week(login.asha, '2026-10-19');
    expect(back).toMatchObject({ status: 'sent_back', decisionComment: 'Add the site visit' });
    await save(login.asha, '2026-10-19', [...back.entries, line('2026-10-21', 240)]);
    await submit(login.asha, '2026-10-19');
    await approve(login.lead, sent.weekId!);

    const done = await week(login.asha, '2026-10-19');
    expect(done).toMatchObject({ status: 'approved', canEdit: false, canCorrect: true });
    expect(done.days.every((d) => !d.editable)).toBe(true);
    await expect(save(login.asha, '2026-10-19', [])).rejects.toThrow(ConflictError);
    // The database refuses too: the hours, the decided version and the week's approved version.
    const [decided] = await db()
      .select()
      .from(timesheetVersions)
      .where(eq(timesheetVersions.weekId, sent.weekId!));
    const lines = 'a submitted timesheet cannot be edited';
    const final = 'a decided timesheet version is never changed';
    expect(
      await refusal(
        as(login.asha, (s) =>
          s.tx.delete(timesheetEntries).where(eq(timesheetEntries.versionId, decided!.id)),
        ),
      ),
    ).toContain(lines);
    expect(
      await refusal(
        as(login.asha, (s) =>
          s.tx
            .update(timesheetEntries)
            .set({ minutes: 1 })
            .where(eq(timesheetEntries.versionId, decided!.id)),
        ),
      ),
    ).toContain(lines);
    for (const change of [{ decidedAt: new Date(0) }, { correctionReason: 'rewritten' }]) {
      expect(
        await refusal(
          as(login.asha, (s) =>
            s.tx.update(timesheetVersions).set(change).where(eq(timesheetVersions.id, decided!.id)),
          ),
        ),
      ).toContain(final);
    }
    const row = { orgId: t.orgId, personId: fx.persons.asha };
    expect(
      await refusal(
        as(login.asha, (s) =>
          s.tx.insert(timesheetEntries).values({
            ...row,
            versionId: decided!.id,
            workDate: '2026-10-23',
            projectCode: 'SITE-ALPHA',
            minutes: 60,
          }),
        ),
      ),
    ).toContain(lines);
    expect(
      await refusal(
        as(login.asha, (s) =>
          s.tx
            .insert(timesheetVersions)
            .values({ ...row, weekId: sent.weekId!, version: 99, status: 'approved' }),
        ),
      ),
    ).toContain('a timesheet version starts as a draft');
    expect(
      await refusal(
        as(login.asha, (s) =>
          s.tx
            .update(timesheetWeeks)
            .set({ approvedVersion: null, status: 'draft' })
            .where(eq(timesheetWeeks.id, sent.weekId!)),
        ),
      ),
    ).toContain('the approved version of a week is one that was approved');
  });

  it('makes a correction wait for the approval it would correct', async () => {
    const waiting = await save(login.bala, '2026-10-12', [line('2026-10-13', 60)]);
    await submit(login.bala, '2026-10-12');
    const request = await requestOf(waiting.weekId!);
    const { release, reached, held, arrived } = gatePair();
    const deciding = as(login.lead, async (s) => {
      await approveRequest(s, request.id, { comment: null }, at);
      reached();
      await held;
    });
    await Promise.race([arrived, deciding]);
    let settled = false;
    const correcting = outcomeOf(
      as(login.bala, async (s) => {
        await startCorrection(s, { weekId: waiting.weekId!, reason: 'One more hour' }, at);
        const entries = [line('2026-10-13', 120)];
        await saveWeek(s, { weekOf: '2026-10-12', entries, breaks: [] }, at);
      }),
    ).finally(() => (settled = true));
    await pause();
    // The approval has not committed: the correction is neither refused nor gone ahead.
    expect(settled).toBe(false);
    release();
    await deciding;
    expect(await correcting).toBe('done');
    const after = await week(login.bala, '2026-10-12');
    expect(after).toMatchObject({
      status: 'draft',
      approvedVersion: 1,
      totals: { loggedMinutes: 120 },
    });
    expect(after.approved?.entries.map((e) => e.minutes)).toEqual([60]);
    await as(login.bala, (s) => discardCorrection(s, { weekId: waiting.weekId! }, at));
  });

  it('does not let a save put back the status a withdrawal has just taken away', async () => {
    const theirs = await save(login.bala, '2026-09-14', [line('2026-09-15', 60)]);
    await submit(login.bala, '2026-09-14');
    const request = await requestOf(theirs.weekId!);
    await as(login.lead, (s) => sendBackRequest(s, request.id, { comment: 'Check' }, at));
    const { release, reached, held, arrived } = gatePair();
    const withdrawing = as(login.bala, async (s) => {
      await withdrawRequest(s, request.id, {}, at);
      reached();
      await held;
    });
    await Promise.race([arrived, withdrawing]);
    let settled = false;
    const saving = outcomeOf(save(login.bala, '2026-09-14', [line('2026-09-15', 90)])).finally(
      () => (settled = true),
    );
    await pause();
    expect(settled).toBe(false);
    release();
    await withdrawing;
    expect(await saving).toBe('done');
    const [row] = await db()
      .select({ status: timesheetWeeks.status })
      .from(timesheetWeeks)
      .where(eq(timesheetWeeks.id, theirs.weekId!));
    expect(row!.status).toBe('draft');
    expect((await week(login.bala, '2026-09-14')).status).toBe('draft');
  });

  it('keeps the approved week counting until its correction is approved', async () => {
    const before = await week(login.asha, '2026-10-19');
    const weekId = before.weekId!;
    const draft = await as(login.asha, (s) =>
      startCorrection(s, { weekId, reason: 'Wrong project on Tuesday' }, at),
    );
    expect(draft).toMatchObject({ status: 'draft', version: 2, approvedVersion: 1 });
    // Dropped unsent, the approved version stands.
    const dropped = await as(login.asha, (s) => discardCorrection(s, { weekId }, at));
    expect(dropped.status).toBe('approved');

    await as(login.asha, (s) => startCorrection(s, { weekId, reason: 'Wrong project' }, at));
    await expect(submit(login.asha, '2026-10-19')).rejects.toThrow(ValidationError);
    await save(login.asha, '2026-10-19', [...before.entries, line('2026-10-22', 60)]);
    await submit(login.asha, '2026-10-19');

    const range = { from: '2026-10-19', to: '2026-10-25' };
    const old = await as(login.lead, (s) => productivity(s, range, at));
    expect(old.total.loggedMinutes).toBe(before.totals.loggedMinutes);
    expect(old.waitingMinutes).toBe(0);
    await approve(login.lead, weekId);
    const now = await as(login.lead, (s) => productivity(s, range, at));
    expect(now.total.loggedMinutes).toBe(before.totals.loggedMinutes + 60);

    const versions = await db()
      .select({ version: timesheetVersions.version, status: timesheetVersions.status })
      .from(timesheetVersions)
      .where(eq(timesheetVersions.weekId, weekId));
    expect(versions.sort((a, b) => a.version - b.version)).toEqual([
      { version: 1, status: 'superseded' },
      { version: 2, status: 'rejected' },
      { version: 3, status: 'approved' },
    ]);
    const audits = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.entityId, weekId));
    expect(audits.map((a) => a.action)).toContain('timesheets.week.approved');
  });

  it('lets a correction be dropped after it is sent back or taken back', async () => {
    const weekId = (await week(login.asha, '2026-10-19')).weekId!;
    const correct = () =>
      as(login.asha, (s) => startCorrection(s, { weekId, reason: 'One more hour' }, at));
    const change = async () => {
      const draft = await week(login.asha, '2026-10-19');
      await save(login.asha, '2026-10-19', [...draft.entries, line('2026-10-23', 60)]);
      await submit(login.asha, '2026-10-19');
    };
    const drop = () => as(login.asha, (s) => discardCorrection(s, { weekId }, at));

    await correct();
    await change();
    await expect(drop()).rejects.toThrow(ConflictError);
    const sentBack = await requestOf(weekId);
    await as(login.lead, (s) => sendBackRequest(s, sentBack.id, { comment: 'Why?' }, at));
    // Someone acting on the request holds it: the drop waits there, holding the week back from
    // nobody. The other way round the two would wait for each other.
    const { release, reached, held, arrived } = gatePair();
    const deciding = db().transaction(async (tx) => {
      await tx.execute(sql`select id from approval_requests where id = ${sentBack.id} for update`);
      reached();
      await held;
    });
    await Promise.race([arrived, deciding]);
    const dropping = outcomeOf(drop());
    await pause();
    await db().transaction((tx) =>
      tx.execute(sql`select id from timesheet_weeks where id = ${weekId} for update nowait`),
    );
    release();
    await deciding;
    expect(await dropping).toBe('done');
    expect((await week(login.asha, '2026-10-19')).status).toBe('approved');

    await correct();
    await change();
    const taken = await requestOf(weekId);
    await as(login.asha, (s) => withdrawRequest(s, taken.id, {}, at));
    expect((await drop()).status).toBe('approved');
    await expect(
      db()
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, sentBack.id)),
    ).resolves.toEqual([{ status: 'withdrawn' }]);
  });

  it('gives each reader the totals of their own scope', async () => {
    const range = { from: '2026-10-19', to: '2026-10-25' };
    const bala = await save(login.bala, '2026-10-19', [line('2026-10-19', 300, 'SITE-BETA')]);
    await submit(login.bala, '2026-10-19');
    await approve(login.lead, bala.weekId!);
    const dev = await save(login.dev, '2026-10-19', [line('2026-10-20', 200)]);
    await submit(login.dev, '2026-10-19');
    // The seat above dev is vacant: the next filled one decides.
    await approve(login.head, dev.weekId!);

    const lead = await as(login.lead, (s) => productivity(s, range, at));
    const head = await as(login.head, (s) => productivity(s, range, at));
    const all = await as(hr, (s) => productivity(s, range, at));
    expect(head.total.loggedMinutes).toBe(lead.total.loggedMinutes + 200);
    expect(all.total.loggedMinutes).toBeGreaterThanOrEqual(head.total.loggedMinutes);
    expect(lead.persons.map((p) => p.name)).not.toContain(fx.names.dev);
    expect(head.teams.map((r) => r.name)).toContain(fx.names.lead);
    expect(lead.projects.map((p) => p.key).sort()).toEqual(['SITE-ALPHA', 'SITE-BETA']);
    expect(lead.total.availableMinutes).toBeGreaterThan(lead.total.loggedMinutes);
    await expect(as(login.asha, (s) => productivity(s, range, at))).rejects.toThrow(
      AccessDeniedError,
    );

    const rows = await as(login.lead, (s) => teamWeeks(s, { weekOf: range.from }, at));
    expect(rows.rows.map((r) => r.personName)).not.toContain(fx.names.dev);
    expect(rows.rows.find((r) => r.personName === fx.names.asha)?.status).toBe('approved');

    const sheet = await as(login.lead, (s) => exportHours(s, range, at));
    const wider = await as(hr, (s) => exportHours(s, range, at));
    expect(sheet.rows).toBeGreaterThan(0);
    expect(wider.rows).toBeGreaterThan(sheet.rows);
    await expect(as(login.asha, (s) => exportHours(s, range, at))).rejects.toThrow(
      AccessDeniedError,
    );
  });

  it('keeps the week start once weeks are stored', async () => {
    const now = await as(hr, (s) => getSettings(s));
    expect(now.weekStartFixed).toBe(true);
    await expect(
      as(hr, (s) =>
        saveSettings(s, {
          weekStartDay: 6,
          maxDayMinutes: now.maxDayMinutes,
          toleranceMinutes: now.toleranceMinutes,
          remindAfterDays: now.remindAfterDays,
          remindApproverAfterDays: now.remindApproverAfterDays,
          fillers: now.fillers,
        }),
      ),
    ).rejects.toThrow(ValidationError);
  });

  it('lets nobody decide their own week: a delegate, or whoever the fallback is', async () => {
    const delegation = await as(login.lead, (s) =>
      createDelegation(s, {
        delegateId: login.asha.userId!,
        startsOn: '2026-10-01',
        endsOn: '2026-11-30',
      }),
    );
    const own = await save(login.asha, '2026-09-14', [line('2026-09-14', 60)]);
    await submit(login.asha, '2026-09-14');
    await expect(approve(login.asha, own.weekId!)).rejects.toThrow(AccessDeniedError);
    const request = await requestOf(own.weekId!);
    await expect(
      as(login.asha, (s) =>
        approveRequest(s, request.id, { comment: null, onBehalfOf: login.lead.userId! }, at),
      ),
    ).rejects.toThrow(AccessDeniedError);
    await approve(login.lead, own.weekId!);
    await as(login.lead, (s) => revokeDelegation(s, delegation.id));

    // Nobody sits above the director: the week goes to the fallback role, never back to its maker.
    top = await addEmployeeLogin(t, {
      name: fx.names.director,
      personId: fx.persons.director,
      roleKey: 'hr_admin',
    });
    const theirs = await save(top, '2026-09-14', [line('2026-09-15', 60)]);
    await submit(top, '2026-09-14');
    await expect(approve(top, theirs.weekId!)).rejects.toThrow(AccessDeniedError);
    await approve(hr, theirs.weekId!);
    // A manager of another line holds a team scope that does not reach this team.
    await expect(
      as(await t.actor('manager'), (s) => openWeek(s, { id: theirs.weekId! }, at)),
    ).rejects.toThrow(NotFoundError);
  });

  it('checks a draft again when it is sent: a leaving date or a lower maximum since', async () => {
    await save(login.chetan, TODAY, [line('2026-10-26', 480), line('2026-10-27', 120)]);
    await db()
      .update(employments)
      .set({ endDate: '2026-10-26' })
      .where(eq(employments.personId, fx.persons.chetan));
    const left = await week(login.chetan, TODAY);
    expect(dayOf(left, '2026-10-27')).toMatchObject({ kind: 'not_employed', editable: true });
    await expect(submit(login.chetan, TODAY)).rejects.toThrow(ValidationError);
    // The hours can still be cleared, and then the week saves.
    await save(login.chetan, TODAY, [line('2026-10-26', 480)]);
    const settings = await as(hr, (s) => getSettings(s));
    const maximum = (maxDayMinutes: number) =>
      as(hr, (s) =>
        saveSettings(s, {
          weekStartDay: settings.weekStartDay,
          maxDayMinutes,
          toleranceMinutes: settings.toleranceMinutes,
          remindAfterDays: settings.remindAfterDays,
          remindApproverAfterDays: settings.remindApproverAfterDays,
          fillers: settings.fillers,
        }),
      );
    await maximum(60);
    await expect(submit(login.chetan, TODAY)).rejects.toThrow(ValidationError);
    await maximum(settings.maxDayMinutes);
    expect((await submit(login.chetan, TODAY)).status).toBe('submitted');
    await db()
      .update(employments)
      .set({ endDate: null })
      .where(eq(employments.personId, fx.persons.chetan));
  });

  it('never changes a day of a closed attendance period', async () => {
    // A week across the start of the period, drafted before it closes and not yet sent.
    await save(login.asha, '2026-09-21', [line('2026-09-25', 60), line('2026-09-26', 90)]);
    // Before the close: two weeks waiting, one sent back, and a correction waiting.
    const waitsThenApproved = await save(login.asha, '2026-09-28', [line('2026-09-29', 120)]);
    await submit(login.asha, '2026-09-28');
    const waitsThenRejected = await save(login.asha, '2026-10-05', [line('2026-10-06', 120)]);
    await submit(login.asha, '2026-10-05');
    const sentBack = await save(login.asha, '2026-10-12', [line('2026-10-13', 90)]);
    await submit(login.asha, '2026-10-12');
    const returned = await requestOf(sentBack.weekId!);
    await as(login.lead, (s) => sendBackRequest(s, returned.id, { comment: 'Which site?' }, at));
    const counted = await week(login.asha, '2026-10-19');
    const correctionId = counted.weekId!;
    await as(login.asha, (s) =>
      startCorrection(s, { weekId: correctionId, reason: 'One more hour' }, at),
    );
    await save(login.asha, '2026-10-19', [...counted.entries, line('2026-10-23', 60)]);
    await submit(login.asha, '2026-10-19');

    const [settings] = await db()
      .select()
      .from(periodCloseSettings)
      .where(eq(periodCloseSettings.legalEntityId, fx.entityId));
    const [period] = await db()
      .insert(periodClosePeriods)
      .values({
        orgId: t.orgId,
        legalEntityId: fx.entityId,
        settingsId: settings!.id,
        fromDate: '2026-09-26',
        toDate: '2026-10-25',
        cutOffDate: '2026-10-30',
        status: 'closed',
        currentVersion: 1,
        closedAt: new Date(),
      })
      .returning();
    const [snapshot] = await db()
      .insert(periodCloseSnapshots)
      .values({
        orgId: t.orgId,
        periodId: period!.id,
        version: 1,
        fromDate: period!.fromDate,
        toDate: period!.toDate,
        legalEntityId: fx.entityId,
        personCount: 1,
      })
      .returning();
    await db().insert(periodCloseSnapshotPeople).values({
      orgId: t.orgId,
      snapshotId: snapshot!.id,
      periodId: period!.id,
      personId: fx.persons.asha,
      legalEntityId: fx.entityId,
      employedFrom: period!.fromDate,
      employedTo: period!.toDate,
      daysInPeriodMilli: 30_000,
      daysEmployedMilli: 30_000,
      workingDaysInPeriodMilli: 24_000,
      workingDaysEmployedMilli: 24_000,
      paidDaysMilli: 30_000,
      lopMilli: 0,
      fingerprint: 'test',
    });

    // Waiting at the close: it can be approved or rejected, never sent back.
    const waiting = await as(login.lead, (s) => openWeek(s, { id: waitsThenApproved.weekId! }, at));
    expect(waiting).toMatchObject({ status: 'submitted', closed: true, approvalBlocked: false });
    const first = await requestOf(waitsThenApproved.weekId!);
    await expect(
      as(login.lead, (s) => sendBackRequest(s, first.id, { comment: 'No' }, at)),
    ).rejects.toThrow(ConflictError);
    await approve(login.lead, waitsThenApproved.weekId!);
    expect((await week(login.asha, '2026-09-28')).status).toBe('approved');

    const second = await requestOf(waitsThenRejected.weekId!);
    await as(login.lead, (s) => rejectRequest(s, second.id, { comment: 'Wrong site' }, at));
    const refused = await week(login.asha, '2026-10-05');
    expect(refused).toMatchObject({
      status: 'rejected',
      decisionComment: 'Wrong site',
      canEdit: false,
      closed: true,
    });
    await expect(save(login.asha, '2026-10-05', [line('2026-10-05', 60)])).rejects.toThrow(
      ConflictError,
    );

    // Sent back before the close: it is not submitted now, and says so.
    const lapsed = await week(login.asha, '2026-10-12');
    expect(lapsed).toMatchObject({ status: 'not_submitted', canEdit: false, canSubmit: false });
    expect(lapsed.entries).toHaveLength(1);
    await expect(submit(login.asha, '2026-10-12')).rejects.toThrow(ConflictError);
    const tidy = await runTimesheetReminders(db(), { now: NOW });
    expect(tidy).toMatchObject({ closed: 1, errors: 0 });
    await expect(
      db()
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, returned.id)),
    ).resolves.toEqual([{ status: 'withdrawn' }]);
    expect((await week(login.asha, '2026-10-12')).status).toBe('not_submitted');

    // A correction waiting at the close would change a closed day: it can only be rejected.
    const blocked = await as(login.lead, (s) => openWeek(s, { id: correctionId }, at));
    expect(blocked).toMatchObject({ status: 'submitted', approvalBlocked: true });
    const third = await requestOf(correctionId);
    await expect(approve(login.lead, correctionId)).rejects.toThrow(ConflictError);
    await as(login.lead, (s) => rejectRequest(s, third.id, { comment: 'Too late' }, at));
    const stands = await week(login.asha, '2026-10-19');
    expect(stands).toMatchObject({
      status: 'approved',
      refusedReason: 'Too late',
      canCorrect: false,
    });
    expect(stands.totals.loggedMinutes).toBe(counted.totals.loggedMinutes);
    await expect(
      as(login.asha, (s) =>
        startCorrection(s, { weekId: correctionId, reason: 'Too late now' }, at),
      ),
    ).rejects.toThrow(ConflictError);

    // Thirty more were typed on a closed day of the sent-back week and set aside.
    await db().execute(sql`
      update timesheet_versions
         set sent = jsonb_set(sent, '{unsent}', ${JSON.stringify([
           { ...line('2026-10-13', 30), leftOut: true },
         ])}::jsonb)
       where week_id = ${sentBack.weekId!}`);
    // Reports count the unsent weeks as such, with what was typed.
    const report = await as(login.lead, (s) =>
      productivity(s, { from: '2026-09-28', to: '2026-10-25' }, at),
    );
    expect(
      report.notSubmitted
        .filter((r) => r.personId === fx.persons.asha)
        .map((r) => [r.weekFrom, r.typedMinutes]),
    ).toEqual([
      ['2026-10-05', 120],
      ['2026-10-12', 120],
    ]);

    // The straddling draft: the closed day's hours were not sent in time; the open days go.
    const across = await week(login.asha, '2026-09-21');
    expect(dayOf(across, '2026-09-26')).toMatchObject({
      locked: true,
      leftOutMinutes: 90,
      loggedMinutes: 0,
    });
    expect(dayOf(across, '2026-09-25').editable).toBe(true);
    await expect(
      save(login.asha, '2026-09-21', [line('2026-09-25', 60), line('2026-09-26', 120)]),
    ).rejects.toThrow(ConflictError);
    const sent = await submit(login.asha, '2026-09-21');
    expect(sent).toMatchObject({ status: 'submitted', totals: { loggedMinutes: 60 } });
    await approve(login.lead, sent.weekId!);
    const stored = await week(login.asha, '2026-09-21');
    expect(stored).toMatchObject({ status: 'approved', totals: { loggedMinutes: 60 } });
    expect(dayOf(stored, '2026-09-26').leftOutMinutes).toBe(90);
    const early = await as(login.lead, (s) =>
      productivity(s, { from: '2026-09-21', to: '2026-09-27' }, at),
    );
    expect(early.notSubmitted).toContainEqual(
      expect.objectContaining({ personId: fx.persons.asha, typedMinutes: 90 }),
    );
    // While a correction waits the hours left out are still counted once.
    const setPeriod = (status: 'closed' | 'reopened') =>
      db().update(periodClosePeriods).set({ status }).where(eq(periodClosePeriods.id, period!.id));
    const stripped = (view: WeekView) =>
      view.entries.map(({ date, projectCode, taskId, minutes, note }) => ({
        date,
        projectCode,
        taskId,
        minutes,
        note,
      }));
    const leftOutOfAsha = async () =>
      (
        await as(login.lead, (s) => productivity(s, { from: '2026-09-21', to: '2026-09-27' }, at))
      ).notSubmitted
        .filter((r) => r.personId === fx.persons.asha)
        .map((r) => r.typedMinutes);
    const correctionOf = () =>
      as(login.asha, (s) =>
        startCorrection(s, { weekId: sent.weekId!, reason: 'Saturday was worked' }, at),
      );
    await correctionOf();
    await save(login.asha, '2026-09-21', [...stripped(stored), line('2026-09-24', 30)]);
    await submit(login.asha, '2026-09-21');
    expect(await leftOutOfAsha()).toEqual([90]);
    const waitingCorrection = await requestOf(sent.weekId!);
    await as(login.lead, (s) => rejectRequest(s, waitingCorrection.id, { comment: 'Not yet' }, at));

    // Reopened, saved, closed again before it is sent: the closed day's hours do not slip through.
    await setPeriod('reopened');
    await correctionOf();
    await save(login.asha, '2026-09-21', stripped(await week(login.asha, '2026-09-21')));
    await setPeriod('closed');
    await expect(submit(login.asha, '2026-09-21')).rejects.toThrow(ConflictError);
    // Reopened again, bringing back only the hours once left out is a change.
    await setPeriod('reopened');
    await save(login.asha, '2026-09-21', stripped(await week(login.asha, '2026-09-21')));
    const brought = await submit(login.asha, '2026-09-21');
    expect(brought).toMatchObject({ status: 'submitted', totals: { loggedMinutes: 150 } });
    // Closed again while that waits: approving would count hours of a closed day, so it is not
    // offered.
    await setPeriod('closed');
    const reclosed = await as(login.lead, (s) => openWeek(s, { id: sent.weekId! }, at));
    expect(reclosed).toMatchObject({ status: 'submitted', closed: false, approvalBlocked: true });
    await expect(approve(login.lead, sent.weekId!)).rejects.toThrow(ConflictError);
    await setPeriod('reopened');
    await approve(login.lead, sent.weekId!);
    await setPeriod('closed');

    // Another person of the same company is not in that snapshot.
    expect((await week(login.bala, '2026-10-05')).canEdit).toBe(true);
  });

  it('keeps what was sent for a day that closed after a send-back', async () => {
    // A period that ends on Wednesday 9 September: the week of the 7th will close only in part.
    const straddling = await save(login.bala, '2026-09-07', [
      line('2026-09-08', 60),
      line('2026-09-10', 60),
    ]);
    await submit(login.bala, '2026-09-07');
    const first = await requestOf(straddling.weekId!);
    await as(login.lead, (s) => sendBackRequest(s, first.id, { comment: 'Check' }, at));
    const inside = await save(login.bala, '2026-08-31', [line('2026-09-01', 60)]);
    await submit(login.bala, '2026-08-31');
    // Changed while still open, and not sent again before the close.
    await save(login.bala, '2026-09-07', [line('2026-09-08', 90), line('2026-09-10', 60)]);

    const [settings] = await db()
      .select()
      .from(periodCloseSettings)
      .where(eq(periodCloseSettings.legalEntityId, fx.entityId));
    const [period] = await db()
      .insert(periodClosePeriods)
      .values({
        orgId: t.orgId,
        legalEntityId: fx.entityId,
        settingsId: settings!.id,
        fromDate: '2026-08-26',
        toDate: '2026-09-09',
        cutOffDate: '2026-09-14',
        status: 'closed',
        currentVersion: 1,
        closedAt: new Date(),
      })
      .returning();
    const [snapshot] = await db()
      .insert(periodCloseSnapshots)
      .values({
        orgId: t.orgId,
        periodId: period!.id,
        version: 1,
        fromDate: period!.fromDate,
        toDate: period!.toDate,
        legalEntityId: fx.entityId,
        personCount: 1,
      })
      .returning();
    await db().insert(periodCloseSnapshotPeople).values({
      orgId: t.orgId,
      snapshotId: snapshot!.id,
      periodId: period!.id,
      personId: fx.persons.bala,
      legalEntityId: fx.entityId,
      employedFrom: period!.fromDate,
      employedTo: period!.toDate,
      daysInPeriodMilli: 15_000,
      daysEmployedMilli: 15_000,
      workingDaysInPeriodMilli: 12_000,
      workingDaysEmployedMilli: 12_000,
      paidDaysMilli: 15_000,
      lopMilli: 0,
      fingerprint: 'test',
    });

    const frozen = await week(login.bala, '2026-09-07');
    // Time entered and never sent is shown as not submitted, not hidden; what was sent still counts.
    expect(dayOf(frozen, '2026-09-08')).toMatchObject({
      locked: true,
      loggedMinutes: 60,
      leftOutMinutes: 30,
    });
    expect(frozen.totals.loggedMinutes).toBe(120);
    const again = await submit(login.bala, '2026-09-07');
    expect(again).toMatchObject({ status: 'submitted', totals: { loggedMinutes: 120 } });
    await approve(login.lead, straddling.weekId!);
    const approved = await week(login.bala, '2026-09-07');
    expect(dayOf(approved, '2026-09-08')).toMatchObject({ loggedMinutes: 60, leftOutMinutes: 30 });
    const reported = await as(login.lead, (s) =>
      productivity(s, { from: '2026-09-08', to: '2026-09-08' }, at),
    );
    expect(reported.persons.find((r) => r.key === fx.persons.bala)?.loggedMinutes).toBe(60);
    expect(reported.notSubmitted.filter((r) => r.personId === fx.persons.bala)).toEqual([
      expect.objectContaining({ weekFrom: '2026-09-07', typedMinutes: 30 }),
    ]);

    // Taken back after its week closed: the person is told at once.
    const request = await requestOf(inside.weekId!);
    await as(login.bala, (s) => withdrawRequest(s, request.id, {}, at));
    const told = await db()
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, login.bala.userId!),
          eq(notifications.eventKey, 'timesheets.week.closed'),
        ),
      );
    expect(told).toHaveLength(1);
    expect((await week(login.bala, '2026-08-31')).status).toBe('not_submitted');
  });

  it('counts and keeps what was typed when closed days open and close around a send-back', async () => {
    const setPeriod = (status: 'closed' | 'reopened') =>
      db()
        .update(periodClosePeriods)
        .set({ status })
        .where(
          and(eq(periodClosePeriods.orgId, t.orgId), eq(periodClosePeriods.fromDate, '2026-08-26')),
        );
    const weekOf = '2026-08-24';
    const sendBack = async (weekId: string) => {
      const request = await requestOf(weekId);
      await as(login.lead, (s) => sendBackRequest(s, request.id, { comment: 'Check' }, at));
    };
    // Thursday's hours are typed while open and sent only after it closed: left out.
    await setPeriod('reopened');
    const theirs = await save(login.bala, weekOf, [line(weekOf, 60), line('2026-08-27', 60)]);
    await setPeriod('closed');
    expect(await submit(login.bala, weekOf)).toMatchObject({ totals: { loggedMinutes: 60 } });
    await sendBack(theirs.weekId!);
    // Reopened and sent again without a save: the total is what the lines and reports count.
    await setPeriod('reopened');
    expect(await submit(login.bala, weekOf)).toMatchObject({ totals: { loggedMinutes: 120 } });
    const listed = await as(login.lead, (s) => waitingWeeks(s));
    expect(listed.find((w) => w.weekId === theirs.weekId)?.totalMinutes).toBe(120);

    // Sent back; Thursday grows and Friday is new; then both days close.
    await sendBack(theirs.weekId!);
    await save(login.bala, weekOf, [
      line(weekOf, 60),
      line('2026-08-27', 90),
      line('2026-08-28', 45),
    ]);
    await setPeriod('closed');
    const figures = (view: WeekView) =>
      ['2026-08-27', '2026-08-28'].map((date) => [
        dayOf(view, date).loggedMinutes,
        dayOf(view, date).leftOutMinutes,
      ]);
    const kept = [
      [60, 30],
      [0, 45],
    ];
    const shown = await week(login.bala, weekOf);
    expect(figures(shown)).toEqual(kept);
    // The screen holds one cell for a day and project, and sends it back whole.
    const cells = oneLineEach(shown.entries).map(
      ({ date, projectCode, taskId, minutes, note }) => ({
        date,
        projectCode,
        taskId,
        minutes,
        note,
      }),
    );
    expect(figures(await save(login.bala, weekOf, cells))).toEqual(kept);
    const [row] = await db()
      .select({ total: timesheetVersions.totalMinutes })
      .from(timesheetVersions)
      .where(eq(timesheetVersions.weekId, theirs.weekId!));
    expect(row!.total).toBe(120);
    const sent = await submit(login.bala, weekOf);
    expect(sent).toMatchObject({ status: 'submitted', totals: { loggedMinutes: 120 } });
    expect(figures(sent)).toEqual(kept);
    const leftOut = async () =>
      (
        await as(login.lead, (s) => productivity(s, { from: weekOf, to: '2026-08-30' }, at))
      ).notSubmitted
        .filter((r) => r.personId === fx.persons.bala)
        .map((r) => r.typedMinutes);
    expect(await leftOut()).toEqual([75]);
    await approve(login.lead, theirs.weekId!);
    const stored = await week(login.bala, weekOf);
    expect(stored).toMatchObject({ status: 'approved', totals: { loggedMinutes: 120 } });
    expect(figures(stored)).toEqual(kept);
    expect(await leftOut()).toEqual([75]);

    // The days reopen. A correction sent as it stands sends the hours the cells show, set-aside
    // ones too.
    await setPeriod('reopened');
    await as(login.bala, (s) =>
      startCorrection(s, { weekId: theirs.weekId!, reason: 'Send the site hours' }, at),
    );
    const again = await submit(login.bala, weekOf);
    expect(again).toMatchObject({ status: 'submitted', totals: { loggedMinutes: 195 } });
    expect(figures(again)).toEqual([
      [90, 0],
      [45, 0],
    ]);
    await approve(login.lead, theirs.weekId!);
    await setPeriod('closed');
  });

  it('reminds once: those who have not sent a week, and whoever holds a waiting one', async () => {
    const sent = await save(login.bala, TODAY, [line('2026-10-26', 60)]);
    await submit(login.bala, TODAY);
    const later = ist('2026-11-04', '09:00');
    const first = await runTimesheetReminders(db(), { now: later });
    expect(first.errors).toBe(0);
    expect(first.notSubmitted).toBeGreaterThan(0);
    expect(first.waiting).toBeGreaterThan(0);
    const again = await runTimesheetReminders(db(), { now: later });
    expect(again).toMatchObject({ notSubmitted: 0, closed: 0, waiting: 0, errors: 0 });
    const inbox = (userId: string, eventKey: string) =>
      db()
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, userId), eq(notifications.eventKey, eventKey)));
    expect(await inbox(login.asha.userId!, 'timesheets.week.missing')).toHaveLength(1);
    expect(await inbox(login.bala.userId!, 'timesheets.week.missing')).toHaveLength(0);
    const told = (await inbox(login.lead.userId!, 'timesheets.week.waiting')).length;
    expect(told).toBeGreaterThan(0);
    const request = await requestOf(sent.weekId!);
    await as(login.lead, (s) => sendBackRequest(s, request.id, { comment: 'Again' }, at));
    await as(login.bala, (s) => submitWeek(s, { weekOf: TODAY }, { now: later }));
    const resent = await runTimesheetReminders(db(), { now: ist('2026-11-09', '09:00') });
    expect(resent.waiting).toBeGreaterThan(0);
    expect((await inbox(login.lead.userId!, 'timesheets.week.waiting')).length).toBeGreaterThan(
      told,
    );
  });

  it('goes on past a message that fails, and says which', async () => {
    const theirs = await save(login.bala, '2026-10-05', [line('2026-10-05', 60)]);
    await submit(login.bala, '2026-10-05');
    const request = await requestOf(theirs.weekId!);
    await as(login.lead, (s) => sendBackRequest(s, request.id, { comment: 'No' }, at));
    const [snapshot] = await db()
      .select({ id: periodCloseSnapshots.id, periodId: periodCloseSnapshots.periodId })
      .from(periodCloseSnapshots)
      .where(
        and(
          eq(periodCloseSnapshots.legalEntityId, fx.entityId),
          eq(periodCloseSnapshots.fromDate, '2026-09-26'),
        ),
      );
    await db().insert(periodCloseSnapshotPeople).values({
      orgId: t.orgId,
      snapshotId: snapshot!.id,
      periodId: snapshot!.periodId,
      personId: fx.persons.bala,
      legalEntityId: fx.entityId,
      employedFrom: '2026-09-26',
      employedTo: '2026-10-25',
      daysInPeriodMilli: 30_000,
      daysEmployedMilli: 30_000,
      workingDaysInPeriodMilli: 24_000,
      workingDaysEmployedMilli: 24_000,
      paidDaysMilli: 30_000,
      lopMilli: 0,
      fingerprint: 'test',
    });
    // Its request is already over, so closing it fails.
    await db()
      .update(approvalRequests)
      .set({ status: 'rejected' })
      .where(eq(approvalRequests.id, request.id));
    await db().update(timesheetSettings).set({ closedSweptAt: null });
    const run = await runTimesheetReminders(db(), { now: ist('2026-11-16', '09:00') });
    expect(run.errors).toBe(1);
    expect(run.failed).toEqual([`closed:2026-10-05:${fx.persons.bala}`]);
    expect(run.notSubmitted).toBeGreaterThan(0);
    // The one that failed is recorded and stepped over: the sweep's mark still moves on.
    const [mark] = await db()
      .select({ at: timesheetSettings.closedSweptAt })
      .from(timesheetSettings);
    expect(mark!.at).not.toBeNull();
  });

  it('tries a message that failed again, long after its period closed', async () => {
    const setPeriod = (status: 'closed' | 'reopened') =>
      db()
        .update(periodClosePeriods)
        // Closed well before every run below, so no overlap of nights can reach back to it.
        .set({ status, closedAt: new Date('2026-11-01T00:00:00Z') })
        .where(
          and(eq(periodClosePeriods.orgId, t.orgId), eq(periodClosePeriods.fromDate, '2026-09-26')),
        );
    await setPeriod('reopened');
    await save(login.bala, '2026-09-28', [line('2026-09-28', 60)]);
    await setPeriod('closed');
    await db().execute(
      sql`create function timesheets_test_refuse() returns trigger language plpgsql
          as $$ begin raise exception 'a passing failure'; end $$`,
    );
    await db().execute(
      sql`create trigger timesheets_test_refuse before insert on timesheet_reminders
          for each row when (new.kind = 'closed') execute function timesheets_test_refuse()`,
    );
    const theirs = `closed:2026-09-28:${fx.persons.bala}`;
    const first = await runTimesheetReminders(db(), { now: ist('2027-01-05', '09:00') });
    expect(first.failed).toContain(theirs);
    await db().execute(sql`drop trigger timesheets_test_refuse on timesheet_reminders`);
    await db().execute(sql`drop function timesheets_test_refuse()`);
    const later = await runTimesheetReminders(db(), { now: ist('2027-01-11', '09:00') });
    expect(later.closed).toBe(1);
    expect(later.failed).not.toContain(theirs);
    const again = await runTimesheetReminders(db(), { now: ist('2027-01-12', '09:00') });
    expect(again.closed).toBe(0);
  });

  /** Counts the statements sent to the database while `work` runs. */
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

  it('asks one query for the navigation, and the home row does not grow with rows', async () => {
    const later = { now: ist('2026-11-04', '10:00') };
    const empty = await countQueries(() => as(login.asha, async () => undefined));
    const nav = await countQueries(() => as(login.asha, (s) => isAskedForTimesheet(s, later)));
    expect(nav - empty).toBe(1);
    // Someone the setting does not name still costs that one query only.
    const other = await countQueries(() => as(hr, (s) => isAskedForTimesheet(s, later)));
    expect(other - (await countQueries(() => as(hr, async () => undefined)))).toBe(1);

    let answer: { dueWeek: string | null } | undefined;
    const ask = () =>
      countQueries(async () => {
        answer = await as(login.asha, (s) => dueTimesheetWeek(s, later));
      });
    const before = await ask();
    expect(answer).toEqual({ dueWeek: '2026-10-26' });
    const many = ['2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'].flatMap(
      (date) => [line(date, 60), line(date, 60, 'SITE-BETA')],
    );
    await as(login.asha, (s) =>
      saveWeek(s, { weekOf: '2026-10-26', entries: many, breaks: [] }, later),
    );
    const after = await ask();
    expect(answer).toEqual({ dueWeek: '2026-10-26' });
    expect(after).toBe(before);
  });

  it('serialises a write and the real period close, whichever comes first', async () => {
    // 28 November: the period of 26 October to 25 November has ended.
    const after = ist('2026-11-28', '10:00');
    const then = { now: after };
    setClockOverride(() => after);
    setPeriodCloseClockOverride(() => after);
    setLeaveClockOverride(() => after);
    const [period] = await as(hr, (s) =>
      periodsFor(s, { legalEntityId: fx.entityId, from: '2026-10-26', to: '2026-10-26' }),
    );
    const periodId = period!.id;
    await as(hr, (s) =>
      recomputeForPeople(
        s,
        { personIds: Object.values(fx.persons), from: '2026-10-26', to: '2026-11-25' },
        then,
      ),
    );
    await as(login.lead, (s) => signOff(s, { periodId }, then));
    await as(login.head, (s) => signOff(s, { periodId }, then));
    await as(hr, (s) =>
      signOff(s, { periodId, groupKey: fx.persons.director, reason: 'Away.' }, then),
    );
    await as(hr, (s) => signOff(s, { periodId, groupKey: 'hr' }, then));
    await as(hr, (s) =>
      convertRemainingAbsences(s, { periodId, reason: 'Absent without leave.' }, then),
    );

    /** The waiting request of a prepared close or reopening, and someone who may decide it. */
    const decisionOn = async (entityId: string) => {
      const [request] = await db()
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(eq(approvalRequests.entityId, entityId));
      const holders = await db()
        .select({ userId: approvalAssignments.approverId })
        .from(approvalAssignments)
        .where(eq(approvalAssignments.requestId, request!.id));
      const admin = await t.actor('admin');
      const actor = [admin, top].find((a) => holders.some((h) => h.userId === a.userId))!;
      return { id: request!.id, actor };
    };
    const periodStatus = async () =>
      (
        await db()
          .select({ status: periodClosePeriods.status })
          .from(periodClosePeriods)
          .where(eq(periodClosePeriods.id, periodId))
      )[0]!.status;

    // The write first: it holds the period open, so the close waits for it to commit.
    const close = await as(hr, (s) => prepareClose(s, { periodId }, then));
    const decision = await decisionOn(close.id);
    const holding = gatePair();
    const writing = as(login.dev, async (s) => {
      await saveWeek(s, { weekOf: TODAY, entries: [line('2026-10-26', 60)], breaks: [] }, then);
      holding.reached();
      await holding.held;
    });
    await Promise.race([holding.arrived, writing]);
    // A second write by the same person queues on their own lock behind the first.
    const second = outcomeOf(save(login.dev, TODAY, [line('2026-10-26', 90)]));
    let closed = false;
    const closing = as(decision.actor, (s) =>
      approveRequest(s, decision.id, { comment: null }, then),
    ).then(() => (closed = true));
    await pause();
    expect(closed).toBe(false);
    holding.release();
    await writing;
    await closing;
    expect(await periodStatus()).toBe('closed');
    // The second either wrote before the close or was refused after it: never a deadlock.
    const late = await second;
    if (late !== 'done') expect(late).toBeInstanceOf(ConflictError);
    const kept = await week(login.dev, TODAY);
    expect(kept.closed).toBe(true);
    expect(kept.entries).toHaveLength(1);

    // The close first, approved and not yet committed: the write waits, then is refused.
    const reopen = await as(hr, (s) =>
      requestReopen(s, { periodId, reason: 'One entry was wrong.' }, then),
    );
    const undo = await decisionOn(reopen.id);
    await as(undo.actor, (s) => approveRequest(s, undo.id, { comment: null }, then));
    const next = await as(hr, (s) => prepareClose(s, { periodId }, then));
    const again = await decisionOn(next.id);
    const shutting = gatePair();
    const committing = as(again.actor, async (s) => {
      await approveRequest(s, again.id, { comment: null }, then);
      shutting.reached();
      await shutting.held;
    });
    await Promise.race([shutting.arrived, committing]);
    let settled = false;
    const outcome = outcomeOf(save(login.dev, TODAY, [line('2026-10-26', 45)])).finally(
      () => (settled = true),
    );
    await pause();
    expect(settled).toBe(false);
    shutting.release();
    await committing;
    expect(await outcome).toBeInstanceOf(ConflictError);
    setClockOverride(() => NOW);
    setPeriodCloseClockOverride(null);
    setLeaveClockOverride(null);
  }, 180_000);
});
