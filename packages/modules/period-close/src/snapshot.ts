import { overtimeClassesOn } from '@solarhr/module-people';
import type { StatutoryWorkFigures } from '@solarhr/db';
import { policyBook } from './policy';
import { registerEntries } from './overtime-register';
import { statutoryPeriod } from './statutory-overtime';
import { and, asc, desc, eq, gte, inArray, lte, ne } from '@solarhr/db/orm';
import {
  people,
  periodCloseAdjustments,
  periodCloseOvertime,
  periodClosePeriods,
  periodCloseSettings,
  periodCloseSnapshotPeople,
  periodCloseSnapshotUses,
  periodCloseSnapshots,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  overtimeRulesOn,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import {
  exportHolidayWorkClaims,
  holidaysFor,
  isWeeklyOff,
  loadDirectory,
  type DailyRecord,
} from '@solarhr/module-attendance';
import { lossOfPay } from '@solarhr/module-leave';
import { personCondition } from '@solarhr/module-people';
import { AUDIT } from './constants';
import { now as clockNow } from './clock';
import { namesOf, require_, trustedSession } from './context';
import { periodClosePermissions as p } from './permissions';
import { periodRow, toCycle } from './periods';
import {
  computePayableDays,
  eachDate,
  formatDays,
  periodContaining,
  toTimeInput,
  type PayableFigures,
  type PeriodStatus,
  type TimeInputShape,
} from './pure';
import { loadPeriodState, type PeriodState } from './state';

/*
 * The snapshot of a closed period: per person, what the payroll run needs without recalculating.
 * It is immutable (the table refuses updates); reopening and closing again writes a new version and
 * the old one stays. Days are thousandths of a day, exact; overtime is approved minutes, never
 * money; holiday work is the list of approved extra-pay claims (the amount comes from the pack).
 */

export type SnapshotRow = typeof periodCloseSnapshots.$inferSelect;
export type SnapshotPersonRow = typeof periodCloseSnapshotPeople.$inferSelect;

const unique = (lists: readonly (readonly string[])[]): string[] =>
  [...new Set(lists.flat())].sort();

/** Which days are working days for a person, over the period (records first, the roster for days with none). */
async function workingDayFlags(
  t: ScopedSession,
  state: PeriodState,
): Promise<Map<string, { date: string; working: boolean }[]>> {
  const { period } = state;
  const days = eachDate(period.fromDate, period.toDate);
  const ids = state.people.map((x) => x.personId);
  const directory = await loadDirectory(t, ids, period.fromDate, period.toDate);
  const holidayCache = new Map<string, Set<string>>();
  const holidaysOn = async (seat: {
    legalEntityId: string | null;
    locationId: string | null;
    stateCode: string | null;
  }): Promise<Set<string>> => {
    const key = `${seat.legalEntityId ?? ''}|${seat.locationId ?? ''}|${seat.stateCode ?? ''}`;
    let set = holidayCache.get(key);
    if (!set) {
      const entries = await holidaysFor(t, { from: period.fromDate, to: period.toDate, ...seat });
      set = new Set(entries.map((e) => e.date));
      holidayCache.set(key, set);
    }
    return set;
  };
  const out = new Map<string, { date: string; working: boolean }[]>();
  for (const person of state.people) {
    const byDate = new Map<string, DailyRecord>(
      (state.records.get(person.personId) ?? []).map((r) => [r.workDate, r]),
    );
    const anchor =
      directory.seatOf(
        person.personId,
        person.employedFrom > period.fromDate ? person.employedFrom : period.fromDate,
      ) ?? directory.seatOf(person.personId, person.employedTo ?? period.toDate);
    const list: { date: string; working: boolean }[] = [];
    for (const date of days) {
      const record = byDate.get(date);
      if (record) {
        list.push({ date, working: record.dayType === 'working' });
        continue;
      }
      const seat = directory.seatOf(person.personId, date) ?? anchor;
      if (!seat) {
        list.push({ date, working: true });
        continue;
      }
      const roster = directory.rosterOf(person.personId, seat, date);
      const off = roster.offDays ? isWeeklyOff(date, roster.offDays) : false;
      const holiday = (await holidaysOn(seat)).has(date);
      list.push({ date, working: !off && !holiday });
    }
    out.set(person.personId, list);
  }
  return out;
}

/**
 * Corrections of loss of pay that the current snapshot of another closed period already carries, netted
 * into it or listed in it as an earlier reversal. A period never counts them again (a reopened period's
 * old version is not current, and the period itself is left out, so a second close recounts its own).
 */
async function carriedElsewhere(
  t: ScopedSession,
  periodId: string,
  personIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const rows = await t.tx
    .select({
      netted: periodCloseSnapshotPeople.nettedReversalIds,
      earlier: periodCloseSnapshotPeople.reversals,
    })
    .from(periodCloseSnapshotPeople)
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .innerJoin(
      periodCloseSnapshots,
      and(
        eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
      ),
    )
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, t.actor.orgId),
        eq(periodClosePeriods.status, 'closed'),
        ne(periodClosePeriods.id, periodId),
        inArray(periodCloseSnapshotPeople.personId, [...personIds]),
      ),
    );
  const out = new Set<string>();
  for (const row of rows) {
    for (const id of row.netted) out.add(id);
    for (const r of row.earlier) out.add(r.reversalId);
  }
  return out;
}

export interface BuiltPerson {
  personId: string;
  legalEntityId: string;
  figures: PayableFigures;
  overtimeClass: 'eligible' | 'exempt' | null;
  overtimeMinutes: number;
  overtimeStatutory: StatutoryWorkFigures | null;
  holidayWork: SnapshotPersonRow['holidayWork'];
  ruleVersionIds: string[];
  fingerprint: string;
}

/** The closed months that cover some days, as they were closed: whom, and what each paid. */
async function closedMonthsOf(
  t: ScopedSession,
  personIds: readonly string[],
  days: readonly string[],
) {
  const sorted = [...days].sort();
  return t.tx
    .select({
      personId: periodCloseSnapshotPeople.personId,
      from: periodClosePeriods.fromDate,
      to: periodClosePeriods.toDate,
      holidayWork: periodCloseSnapshotPeople.holidayWork,
    })
    .from(periodCloseSnapshotPeople)
    .innerJoin(
      periodCloseSnapshots,
      eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
    )
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, t.actor.orgId),
        inArray(periodCloseSnapshotPeople.personId, [...personIds]),
        eq(periodClosePeriods.status, 'closed'),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
        lte(periodClosePeriods.fromDate, sorted[sorted.length - 1]!),
        gte(periodClosePeriods.toDate, sorted[0]!),
      ),
    );
}

/**
 * The holiday work for money on some days, as the closes that paid it recorded it: what was paid,
 * not what the claims say today.
 */
export async function paidHolidayWork(
  t: ScopedSession,
  personIds: readonly string[],
  days: readonly string[],
): Promise<{ personId: string; workDate: string }[]> {
  return (await closedMonthsOf(t, personIds, days)).flatMap((r) =>
    r.holidayWork
      .filter((h) => days.includes(h.workDate))
      .map((h) => ({ personId: r.personId, workDate: h.workDate })),
  );
}

/**
 * Holiday work for money, on a day off in a week straddling this month's start, whose own month is
 * not closed: what it pays stands against this month's overtime, so this month waits for it.
 */
export async function earlierHolidayWorkOpen(
  t: ScopedSession,
  state: PeriodState,
): Promise<{ personId: string; date: string }[]> {
  const { period } = state;
  const ids = state.people.map((x) => x.personId);
  if (ids.length === 0) return [];
  // Holiday work is set against overtime only where a statutory figure binds pay and the company
  // pays the larger of the two: otherwise there is nothing to wait for.
  const rules = await overtimeRulesOn(t.tx, t.actor.orgId, period.fromDate);
  const nets = rules.weeklyOffMoney === 'larger' && (rules.statutoryFloor || rules.statutoryHours);
  if (!nets) return [];
  const classes = await overtimeClassesOn(t.tx, t.actor.orgId, ids, period.fromDate, {
    periodTo: period.toDate,
  });
  const eligible = ids.filter((id) => classes.get(id)?.overtimeClass === 'eligible');
  if (eligible.length === 0) return [];
  const statutory = await statutoryPeriod(
    t,
    await policyBook(t),
    period,
    eligible,
    state.records,
    new Map(state.people.map((x) => [x.personId, x.employedTo])),
  );
  const carried = [...(statutory?.people ?? [])].flatMap(([personId, x]) =>
    x.carriedDates.map((date) => ({ personId, date })),
  );
  if (carried.length === 0) return [];
  const days = carried.map((x) => x.date).sort();
  const claimed = new Set(
    (
      await exportHolidayWorkClaims(t, { from: days[0]!, to: days[days.length - 1]! })
    ).extraPayItems.map((c) => `${c.personId}|${c.workDate}`),
  );
  const closed = await closedMonthsOf(t, eligible, days);
  // A day before the company's first month is in none that could ever be closed.
  const cycle = (
    await t.tx
      .select()
      .from(periodCloseSettings)
      .where(
        and(
          eq(periodCloseSettings.orgId, t.actor.orgId),
          eq(periodCloseSettings.legalEntityId, period.legalEntityId),
        ),
      )
  ).map(toCycle);
  return carried.filter(
    (x) =>
      periodContaining(cycle, x.date) !== null &&
      claimed.has(`${x.personId}|${x.date}`) &&
      !closed.some((m) => m.personId === x.personId && m.from <= x.date && x.date <= m.to),
  );
}

/** What a closed month holds for one person, at its current version; null while it is open. */
export async function closedPersonMonth(
  t: ScopedSession,
  input: { personId: string; legalEntityId: string; periodFrom: string },
): Promise<SnapshotPersonRow | null> {
  const [found] = await t.tx
    .select({ person: periodCloseSnapshotPeople })
    .from(periodCloseSnapshotPeople)
    .innerJoin(
      periodCloseSnapshots,
      eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
    )
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, t.actor.orgId),
        eq(periodCloseSnapshotPeople.personId, input.personId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
        eq(periodClosePeriods.fromDate, input.periodFrom),
        eq(periodClosePeriods.status, 'closed'),
        eq(periodCloseSnapshots.version, periodClosePeriods.currentVersion),
      ),
    );
  return found?.person ?? null;
}

/** What the month held for a person as it was last closed at a moment; null if not closed by then. */
export async function personMonthAsOf(
  t: ScopedSession,
  input: { personId: string; legalEntityId: string; periodFrom: string; at: Date },
): Promise<SnapshotPersonRow | null> {
  const [found] = await t.tx
    .select({ person: periodCloseSnapshotPeople })
    .from(periodCloseSnapshotPeople)
    .innerJoin(
      periodCloseSnapshots,
      eq(periodCloseSnapshots.id, periodCloseSnapshotPeople.snapshotId),
    )
    .innerJoin(periodClosePeriods, eq(periodClosePeriods.id, periodCloseSnapshotPeople.periodId))
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, t.actor.orgId),
        eq(periodCloseSnapshotPeople.personId, input.personId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
        eq(periodClosePeriods.fromDate, input.periodFrom),
        lte(periodCloseSnapshots.createdAt, input.at),
      ),
    )
    .orderBy(desc(periodCloseSnapshots.version))
    .limit(1);
  return found?.person ?? null;
}

/** Whether a month as it now stands holds more overtime or holiday work than it did. */
export function holdsMore(now: SnapshotPersonRow, before: SnapshotPersonRow): boolean {
  return (
    now.overtimeMinutes > before.overtimeMinutes ||
    now.holidayWork.length > before.holidayWork.length ||
    (now.overtimeStatutory?.minutes ?? 0) > (before.overtimeStatutory?.minutes ?? 0)
  );
}

/** Whether a closed month holds anything paid as overtime or holiday work for the person. */
export function paysExtra(row: SnapshotPersonRow): boolean {
  const statute = row.overtimeStatutory;
  return (
    row.overtimeMinutes > 0 ||
    row.holidayWork.length > 0 ||
    Boolean(
      statute &&
      !statute.rejected &&
      (statute.statutoryFloor || statute.statutoryHours) &&
      statute.minutes > 0,
    )
  );
}

/** The statutory rules count among what made the figures only where they can change pay. */
const statutoryVersions = (figures: StatutoryWorkFigures | undefined): string[][] =>
  figures && (figures.statutoryFloor || figures.statutoryHours) ? [figures.versionIds] : [];

/** Works out the snapshot of a period from the live state (no writes). */
export async function buildSnapshotFigures(
  t: ScopedSession,
  state: PeriodState,
): Promise<BuiltPerson[]> {
  const { period } = state;
  const ids = state.people.map((x) => x.personId);
  if (ids.length === 0) return [];
  const settings = await t.tx
    .select()
    .from(periodCloseSettings)
    .where(
      and(
        eq(periodCloseSettings.orgId, t.actor.orgId),
        eq(periodCloseSettings.legalEntityId, period.legalEntityId),
      ),
    );
  const cycle = settings.map(toCycle);
  const periodStartOf = (date: string): string | null =>
    periodContaining(cycle, date)?.from ?? null;

  // The period's own dates. Corrections of its days come in `reversalsOfDays`, whenever they were made.
  const lop = await lossOfPay(t, { from: period.fromDate, to: period.toDate, personIds: ids });
  const adjustments = await t.tx
    .select()
    .from(periodCloseAdjustments)
    .where(
      and(
        eq(periodCloseAdjustments.orgId, t.actor.orgId),
        eq(periodCloseAdjustments.status, 'approved'),
        inArray(periodCloseAdjustments.personId, ids),
        gte(periodCloseAdjustments.effectiveOn, period.fromDate),
        lte(periodCloseAdjustments.effectiveOn, period.toDate),
      ),
    );
  const overtime = await t.tx
    .select()
    .from(periodCloseOvertime)
    .where(
      and(
        eq(periodCloseOvertime.orgId, t.actor.orgId),
        eq(periodCloseOvertime.periodId, period.id),
        eq(periodCloseOvertime.status, 'approved'),
        inArray(periodCloseOvertime.personId, ids),
      ),
    );
  const classes = await overtimeClassesOn(t.tx, t.actor.orgId, ids, period.fromDate, {
    periodTo: period.toDate,
  });
  const eligible = ids.filter((id) => classes.get(id)?.overtimeClass === 'eligible');
  const statutory =
    eligible.length > 0
      ? await statutoryPeriod(
          t,
          await policyBook(t),
          period,
          eligible,
          state.records,
          new Map(state.people.map((x) => [x.personId, x.employedTo])),
        )
      : null;
  const claims = await exportHolidayWorkClaims(t, { from: period.fromDate, to: period.toDate });
  // A week straddling the start: what the earlier period paid for its days off as holiday work.
  const carriedDays = [...(statutory?.people.values() ?? [])].flatMap((x) => x.carriedDates).sort();
  const earlierPaid = carriedDays.length > 0 ? await paidHolidayWork(t, eligible, carriedDays) : [];
  const figuresOf = (id: string): StatutoryWorkFigures | null => {
    const person = statutory?.people.get(id);
    if (!person) return null;
    const figures = rejected.has(id) ? { ...person.figures, rejected: true } : person.figures;
    if (!figures.offWeeks) return figures;
    const count = (claims: readonly { personId: string; workDate: string }[], dates: string[]) =>
      claims.filter((c) => c.personId === id && dates.includes(c.workDate)).length;
    return {
      ...figures,
      offWeeks: figures.offWeeks.map((week, i) => ({
        ...week,
        claims: count(claims.extraPayItems, person.offWeekDates[i]!.dates),
        earlierClaims: count(earlierPaid, person.offWeekDates[i]!.carriedDates),
      })),
    };
  };
  const working = await workingDayFlags(t, state);
  // Worked out from the records themselves, so that what the law gives does not depend on anyone
  // having asked for the company's count, or on its approval.
  // Rejected: no overtime for that month, by the company's count or the statute's.
  const rejected = new Set(
    (
      await t.tx
        .select({ personId: periodCloseOvertime.personId })
        .from(periodCloseOvertime)
        .where(
          and(
            eq(periodCloseOvertime.orgId, t.actor.orgId),
            eq(periodCloseOvertime.periodId, period.id),
            eq(periodCloseOvertime.status, 'rejected'),
          ),
        )
    ).map((r) => r.personId),
  );
  const overtimeOf = new Map(overtime.map((o) => [o.personId, o]));
  const carried = await carriedElsewhere(t, period.id, ids);
  const out: BuiltPerson[] = [];
  for (const person of state.people) {
    const id = person.personId;
    const figures = computePayableDays({
      period: { from: period.fromDate, to: period.toDate },
      employment: { from: person.employedFrom, to: person.employedTo },
      workingDays: working.get(id) ?? [],
      lop: {
        entries: lop.days
          .filter((d) => d.personId === id)
          .map((d) => ({ id: d.id, workDate: d.workDate, milliDays: d.milliDays })),
        // Made inside the period (earlier days taken back here) and every correction of this period's
        // days, whenever it was made (before, during or after); one list, each correction once.
        reversals: [
          ...new Map([...lop.reversals, ...lop.reversalsOfDays].map((r) => [r.id, r])).values(),
        ]
          .filter((r) => r.personId === id)
          .map((r) => ({
            id: r.id,
            originalWorkDate: r.originalWorkDate,
            effectiveOn: r.effectiveOn,
            milliDays: r.milliDays,
          })),
      },
      carriedElsewhere: carried,
      lateLop: adjustments
        .filter((a) => a.personId === id)
        .map((a) => ({ id: a.id, workDate: a.workDate, milliDays: a.milliDays })),
      periodStartOf,
    });
    const holidayWork = claims.extraPayItems
      .filter((c) => c.personId === id)
      .map((c) => ({
        claimId: c.claimId,
        workDate: c.workDate,
        dayKind: c.dayKind,
        workedMinutes: c.workedMinutes,
        policyVersionIds: [...c.policyVersionIds],
      }));
    const ot = overtimeOf.get(id);
    const classed = classes.get(id)?.overtimeClass ?? null;
    // Never money for an exempt person, whatever was recorded before they were classed.
    const exempt = classed === 'exempt';
    out.push({
      personId: id,
      legalEntityId: period.legalEntityId,
      figures,
      overtimeClass: classed,
      overtimeMinutes: ot && !exempt ? ot.countedMinutes : 0,
      overtimeStatutory: figuresOf(id),
      holidayWork: exempt ? [] : holidayWork,
      ruleVersionIds: unique([
        ...(state.records.get(id) ?? []).map((r) => r.versionIds),
        ot ? ot.policyVersionIds : [],
        ...statutoryVersions(statutory?.people.get(id)?.figures),
        ...(exempt ? [] : holidayWork.map((h) => h.policyVersionIds)),
      ]),
      fingerprint: state.fingerprints.get(id) ?? '',
    });
  }
  return out;
}

/** Writes the next snapshot version of a period (inside the closing decision's transaction). */
export async function writeSnapshot(
  t: ScopedSession,
  state: PeriodState,
  input: { requestId: string | null; preparedBy: string | null; closedBy: string | null },
): Promise<{ snapshot: SnapshotRow; people: number }> {
  const { period } = state;
  const built = await buildSnapshotFigures(t, state);
  const version = period.currentVersion + 1;
  // The register as it stands now: what is read of this month from here on.
  const overtimeRegister = await registerEntries(t, period, state.today, clockNow());
  const [snapshot] = await t.tx
    .insert(periodCloseSnapshots)
    .values({
      orgId: t.actor.orgId,
      periodId: period.id,
      version,
      requestId: input.requestId,
      preparedBy: input.preparedBy,
      closedBy: input.closedBy,
      fromDate: period.fromDate,
      toDate: period.toDate,
      legalEntityId: period.legalEntityId,
      personCount: built.length,
      overtimeRegister,
      ruleVersionIds: unique(built.map((b) => b.ruleVersionIds)),
    })
    .returning();
  if (built.length > 0) {
    await t.tx.insert(periodCloseSnapshotPeople).values(
      built.map((b) => ({
        orgId: t.actor.orgId,
        snapshotId: snapshot!.id,
        periodId: period.id,
        personId: b.personId,
        legalEntityId: b.legalEntityId,
        departmentId: null,
        employedFrom: b.figures.employedFrom,
        employedTo: b.figures.employedTo,
        daysInPeriodMilli: b.figures.daysInPeriodMilli,
        daysEmployedMilli: b.figures.daysEmployedMilli,
        workingDaysInPeriodMilli: b.figures.workingDaysInPeriodMilli,
        workingDaysEmployedMilli: b.figures.workingDaysEmployedMilli,
        paidDaysMilli: b.figures.paidDaysMilli,
        lopMilli: b.figures.lopMilli,
        nettedReversalIds: b.figures.nettedReversalIds,
        lateLop: b.figures.lateLop,
        reversals: b.figures.reversals,
        overtimeMinutes: b.overtimeMinutes,
        overtimeClass: b.overtimeClass,
        overtimeStatutory: b.overtimeStatutory,
        holidayWork: b.holidayWork,
        ruleVersionIds: b.ruleVersionIds,
        fingerprint: b.fingerprint,
      })),
    );
  }
  await t.audit({
    action: 'period_close.snapshot.created',
    entityType: AUDIT.snapshot,
    entityId: snapshot!.id,
    after: { periodId: period.id, version, people: built.length },
  });
  return { snapshot: snapshot!, people: built.length };
}

// ---------------------------------------------------------------------------------------------
// What the payroll run reads

export interface PayablePerson {
  personId: string;
  personName: string;
  employedFrom: string;
  employedTo: string;
  joinedInPeriod: boolean;
  leftInPeriod: boolean;
  /** Exact decimals (thousandths of a day): "31", "15.5". */
  daysInPeriod: string;
  daysEmployed: string;
  workingDaysInPeriod: string;
  workingDaysEmployed: string;
  paidDays: string;
  lopDays: string;
  /** Thousandths of a day, for exact arithmetic. */
  milli: {
    daysInPeriod: number;
    daysEmployed: number;
    workingDaysInPeriod: number;
    workingDaysEmployed: number;
    paidDays: number;
    lop: number;
  };
  /** Late loss of pay: dated adjustments for days in earlier closed periods. */
  lateLop: { periodFrom: string; days: string; milliDays: number; adjustmentId: string }[];
  /** Earlier loss of pay taken back inside this period (pay back; the engine's TimeInput has no slot for it). */
  earlierReversals: {
    periodFrom: string;
    days: string;
    milliDays: number;
    reversalId: string;
    originalWorkDate: string;
    effectiveOn: string;
  }[];
  /** Approved overtime minutes (hours are minutes / 60; the payroll engine prices them). */
  overtimeMinutes: number;
  /** Statutory overtime of someone eligible for it; null for anyone else. */
  overtimeStatutory: StatutoryWorkFigures | null;
  /** Approved holiday-work claims whose outcome is extra pay; the amount comes from the statutory pack. */
  holidayWorkExtraPay: SnapshotPersonRow['holidayWork'];
  ruleVersionIds: string[];
  /** Fills the payroll engine's `TimeInput` without recalculating. */
  timeInput: TimeInputShape;
}

export interface PayableDaysResult {
  period: {
    id: string;
    legalEntityId: string;
    from: string;
    to: string;
    status: PeriodStatus;
  };
  snapshotId: string;
  version: number;
  closedAt: string;
  /** Payroll runs that have used this version. */
  usedBy: { reference: string; usedAt: string }[];
  people: PayablePerson[];
}

/**
 * Payable days per person for a closed period: the latest closed version, or a named earlier one.
 * People out of the caller's scope are absent. Needs `period.snapshot.read`.
 */
export async function payableDays(
  s: ScopedSession,
  input: { periodId: string; personIds?: readonly string[]; version?: number },
): Promise<PayableDaysResult> {
  require_(s, p['period.snapshot.read']);
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  if (input.version === undefined && period.status !== 'closed')
    throw new ConflictError('errors.periodClose.notClosed');
  const version = input.version ?? period.currentVersion;
  const [snapshot] = await t.tx
    .select()
    .from(periodCloseSnapshots)
    .where(
      and(
        eq(periodCloseSnapshots.orgId, s.actor.orgId),
        eq(periodCloseSnapshots.periodId, period.id),
        eq(periodCloseSnapshots.version, version),
      ),
    );
  if (!snapshot) throw new NotFoundError();
  const visible = new Set(
    (
      await t.tx
        .select({ id: people.id })
        .from(people)
        .where(await personCondition(s, p['period.snapshot.read']))
    ).map((r) => r.id),
  );
  const rows = await t.tx
    .select()
    .from(periodCloseSnapshotPeople)
    .where(
      and(
        eq(periodCloseSnapshotPeople.orgId, s.actor.orgId),
        eq(periodCloseSnapshotPeople.snapshotId, snapshot.id),
      ),
    )
    .orderBy(asc(periodCloseSnapshotPeople.personId));
  const wanted = input.personIds ? new Set(input.personIds) : null;
  const chosen = rows.filter((r) => visible.has(r.personId) && (!wanted || wanted.has(r.personId)));
  const names = await namesOf(
    t,
    chosen.map((r) => r.personId),
  );
  const uses = await t.tx
    .select()
    .from(periodCloseSnapshotUses)
    .where(
      and(
        eq(periodCloseSnapshotUses.orgId, s.actor.orgId),
        eq(periodCloseSnapshotUses.snapshotId, snapshot.id),
      ),
    )
    .orderBy(asc(periodCloseSnapshotUses.usedAt));
  return {
    period: {
      id: period.id,
      legalEntityId: period.legalEntityId,
      from: period.fromDate,
      to: period.toDate,
      status: period.status as PeriodStatus,
    },
    snapshotId: snapshot.id,
    version: snapshot.version,
    closedAt: snapshot.createdAt.toISOString(),
    usedBy: uses.map((u) => ({ reference: u.reference, usedAt: u.usedAt.toISOString() })),
    people: chosen.map((r) => presentPerson(r, period, names.get(r.personId) ?? '')),
  };
}

/** The stored figures of one person as the payroll run reads them. */
function presentPerson(
  r: Pick<
    SnapshotPersonRow,
    | 'personId'
    | 'employedFrom'
    | 'employedTo'
    | 'daysInPeriodMilli'
    | 'daysEmployedMilli'
    | 'workingDaysInPeriodMilli'
    | 'workingDaysEmployedMilli'
    | 'paidDaysMilli'
    | 'lopMilli'
    | 'lateLop'
    | 'reversals'
    | 'overtimeMinutes'
    | 'overtimeStatutory'
    | 'holidayWork'
    | 'ruleVersionIds'
  >,
  period: { fromDate: string; toDate: string },
  personName: string,
): PayablePerson {
  return {
    personId: r.personId,
    personName,
    employedFrom: r.employedFrom,
    employedTo: r.employedTo,
    joinedInPeriod: r.employedFrom > period.fromDate,
    leftInPeriod: r.employedTo < period.toDate,
    daysInPeriod: formatDays(r.daysInPeriodMilli),
    daysEmployed: formatDays(r.daysEmployedMilli),
    workingDaysInPeriod: formatDays(r.workingDaysInPeriodMilli),
    workingDaysEmployed: formatDays(r.workingDaysEmployedMilli),
    paidDays: formatDays(r.paidDaysMilli),
    lopDays: formatDays(r.lopMilli),
    milli: {
      daysInPeriod: r.daysInPeriodMilli,
      daysEmployed: r.daysEmployedMilli,
      workingDaysInPeriod: r.workingDaysInPeriodMilli,
      workingDaysEmployed: r.workingDaysEmployedMilli,
      paidDays: r.paidDaysMilli,
      lop: r.lopMilli,
    },
    lateLop: r.lateLop.map((l) => ({ ...l, days: formatDays(l.milliDays) })),
    earlierReversals: r.reversals.map((x) => ({ ...x, days: formatDays(x.milliDays) })),
    overtimeMinutes: r.overtimeMinutes,
    overtimeStatutory: r.overtimeStatutory,
    holidayWorkExtraPay: r.holidayWork,
    ruleVersionIds: r.ruleVersionIds,
    timeInput: toTimeInput(r),
  };
}

/**
 * The payable days of a period that has not closed yet (or any period) worked out now from the live
 * records, for the register's preview and for the payroll run to see what is coming. Nothing is
 * stored. Needs `period.snapshot.read`.
 */
export async function previewPayableDays(
  s: ScopedSession,
  input: { periodId: string; personIds?: readonly string[] },
  options: { now?: Date } = {},
): Promise<{ period: PayableDaysResult['period']; people: PayablePerson[] }> {
  require_(s, p['period.snapshot.read']);
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  const state = await loadPeriodState(t, period, options.now ?? clockNow());
  const visible = new Set(
    (
      await t.tx
        .select({ id: people.id })
        .from(people)
        .where(await personCondition(s, p['period.snapshot.read']))
    ).map((r) => r.id),
  );
  const wanted = input.personIds ? new Set(input.personIds) : null;
  const built = (await buildSnapshotFigures(t, state)).filter(
    (b) => visible.has(b.personId) && (!wanted || wanted.has(b.personId)),
  );
  return {
    period: {
      id: period.id,
      legalEntityId: period.legalEntityId,
      from: period.fromDate,
      to: period.toDate,
      status: period.status as PeriodStatus,
    },
    people: built.map((b) =>
      presentPerson(
        {
          personId: b.personId,
          employedFrom: b.figures.employedFrom,
          employedTo: b.figures.employedTo,
          daysInPeriodMilli: b.figures.daysInPeriodMilli,
          daysEmployedMilli: b.figures.daysEmployedMilli,
          workingDaysInPeriodMilli: b.figures.workingDaysInPeriodMilli,
          workingDaysEmployedMilli: b.figures.workingDaysEmployedMilli,
          paidDaysMilli: b.figures.paidDaysMilli,
          lopMilli: b.figures.lopMilli,
          lateLop: b.figures.lateLop,
          reversals: b.figures.reversals,
          overtimeMinutes: b.overtimeMinutes,
          overtimeStatutory: b.overtimeStatutory,
          holidayWork: b.holidayWork,
          ruleVersionIds: b.ruleVersionIds,
        },
        period,
        state.names.get(b.personId) ?? '',
      ),
    ),
  };
}

/** Versions of a period's snapshot, newest first, with whether payroll used them. Needs `period.snapshot.read`. */
export async function snapshotVersions(
  s: ScopedSession,
  input: { periodId: string },
): Promise<{ version: number; closedAt: string; people: number; used: boolean }[]> {
  require_(s, p['period.snapshot.read']);
  const t = trustedSession(s);
  const rows = await t.tx
    .select()
    .from(periodCloseSnapshots)
    .where(
      and(
        eq(periodCloseSnapshots.orgId, s.actor.orgId),
        eq(periodCloseSnapshots.periodId, input.periodId),
      ),
    )
    .orderBy(desc(periodCloseSnapshots.version));
  const uses = await t.tx
    .select({ snapshotId: periodCloseSnapshotUses.snapshotId })
    .from(periodCloseSnapshotUses)
    .where(
      and(
        eq(periodCloseSnapshotUses.orgId, s.actor.orgId),
        eq(periodCloseSnapshotUses.periodId, input.periodId),
      ),
    );
  const used = new Set(uses.map((u) => u.snapshotId));
  return rows.map((r) => ({
    version: r.version,
    closedAt: r.createdAt.toISOString(),
    people: r.personCount,
    used: used.has(r.id),
  }));
}

/**
 * The payroll run records that it used a period's payable days. From then on the period cannot be
 * reopened: a correction is a reversal or late loss of pay dated in the open period. Needs
 * `period.snapshot.use`. Repeating the same reference is harmless.
 */
export async function markSnapshotUsed(
  s: ScopedSession,
  input: { periodId: string; reference: string; version?: number },
  options: { now?: Date } = {},
): Promise<{ snapshotId: string; version: number }> {
  require_(s, p['period.snapshot.use']);
  const reference = input.reference.trim();
  if (reference.length < 1 || reference.length > 100)
    throw new ValidationError('errors.periodClose.badReference');
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  if (period.status !== 'closed') throw new ConflictError('errors.periodClose.notClosed');
  const version = input.version ?? period.currentVersion;
  if (version !== period.currentVersion)
    throw new ConflictError('errors.periodClose.notCurrentVersion');
  const [snapshot] = await t.tx
    .select()
    .from(periodCloseSnapshots)
    .where(
      and(
        eq(periodCloseSnapshots.orgId, s.actor.orgId),
        eq(periodCloseSnapshots.periodId, period.id),
        eq(periodCloseSnapshots.version, version),
      ),
    );
  if (!snapshot) throw new NotFoundError();
  const inserted = await t.tx
    .insert(periodCloseSnapshotUses)
    .values({
      orgId: s.actor.orgId,
      snapshotId: snapshot.id,
      periodId: period.id,
      usedBy: s.actor.userId,
      reference,
      usedAt: options.now ?? clockNow(),
    })
    .onConflictDoNothing()
    .returning({ id: periodCloseSnapshotUses.id });
  if (inserted[0]) {
    await s.audit({
      action: 'period_close.snapshot.used',
      entityType: AUDIT.snapshot,
      entityId: snapshot.id,
      after: { periodId: period.id, version },
    });
  }
  return { snapshotId: snapshot.id, version };
}

export async function snapshotIsUsed(
  t: ScopedSession,
  periodId: string,
  version?: number,
): Promise<boolean> {
  const rows = await t.tx
    .select({ id: periodCloseSnapshotUses.id, v: periodCloseSnapshots.version })
    .from(periodCloseSnapshotUses)
    .innerJoin(
      periodCloseSnapshots,
      eq(periodCloseSnapshots.id, periodCloseSnapshotUses.snapshotId),
    )
    .where(
      and(
        eq(periodCloseSnapshotUses.orgId, t.actor.orgId),
        eq(periodCloseSnapshotUses.periodId, periodId),
      ),
    );
  return rows.some((r) => version === undefined || r.v === version);
}
