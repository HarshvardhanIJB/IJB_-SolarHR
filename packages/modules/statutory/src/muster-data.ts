import { and, asc, eq, gte, inArray, lte } from '@solarhr/db/orm';
import {
  attendanceLateDecisions,
  departments,
  employments,
  exitCases,
  leaveLedgerEntries,
  locations,
  statutoryMusterNotes,
  type Database,
} from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import {
  DEFAULT_DAY_CODES,
  codeForDay,
  codeSetOn,
  eachDate,
  legendOf,
  loadDirectory,
  type LeaveDayDetail,
} from '@solarhr/module-attendance';
import { leaveTaken, listLeaveTypes, periodBalances } from '@solarhr/module-leave';
import {
  getPeriod,
  loadPeriodState,
  payableDays,
  periodCloseNow,
  periodCloseToday,
  previewPayableDays,
  trustedSession,
} from '@solarhr/module-period-close';
import type { MusterData, MusterLayout, MusterPerson, MusterStatus } from './pure';

export type { Database };

/*
 * The rows of a company muster, read from what the other modules store: everyone the caller may see
 * who was employed in the attendance cycle (whether or not a pay run exists), their daily records shown in the company's
 * codes, their leave as the leave module states it, and the payable days and loss of pay exactly as
 * period close has them (worked out now while the period is open, its stored snapshot once closed).
 * The caller says whom they may see; only those people are read into the muster, so nothing in it
 * (no row, no count) comes from anyone else. The reads themselves are the system's.
 */

const NOT_PRESENT = 0;

function presentOf(status: string, flags: readonly string[]): number {
  const halfLeave = flags.includes('half_day_leave');
  if (status === 'present' || status === 'work_from_home' || status === 'on_duty')
    return halfLeave ? 0.5 : 1;
  if (status === 'half_day') return halfLeave ? NOT_PRESENT : 0.5;
  return NOT_PRESENT;
}

export interface MusterPeriod {
  id: string;
  from: string;
  to: string;
  status: string;
}

const BALANCE_SOURCES = new Set<string>([
  'leave_opening',
  'leave_credited',
  'leave_taken',
  'leave_encashment',
  'leave_other',
  'leave_closing',
]);

/**
 * One person's balances over the cycle, by leave type: only types that keep a balance. Each column
 * is the ledger's own lines of its kind.
 */
type Balances = Record<
  'opening' | 'credited' | 'taken' | 'encashed' | 'other' | 'closing',
  Record<string, number>
>;
const emptyBalances = (): Balances => ({
  opening: {},
  credited: {},
  taken: {},
  encashed: {},
  other: {},
  closing: {},
});

export async function musterData(
  s: ScopedSession,
  input: {
    legalEntityId: string;
    entityName: string;
    periodId: string;
    layout: MusterLayout;
    visible: ReadonlySet<string>;
    /** Whose encashed days the reader may see; nobody's when left out. */
    encashmentFor?: ReadonlySet<string>;
  },
  options: { now?: Date } = {},
): Promise<{ data: MusterData; period: MusterPeriod; codes: string[] }> {
  const t = trustedSession(s);
  const at = options.now ?? periodCloseNow();
  const period = await getPeriod(t, input.periodId);
  if (period.legalEntityId !== input.legalEntityId) throw new NotFoundError();
  const today = await periodCloseToday(t, at);
  const { fromDate: from, toDate: to } = period;
  const dates = eachDate(from, to);
  const closed = period.status === 'closed';
  // A closed cycle's leave is as it was recorded up to its close, as its paid days are: what is
  // recorded later, even if dated in the cycle, does not restate the sheet.
  const recordedUpTo = closed ? (period.closedAt ?? undefined) : undefined;

  const state = await loadPeriodState(t, period, at);
  const seen = state.people.filter((x) => input.visible.has(x.personId));
  const ids = seen.map((x) => x.personId);
  const figures = ids.length
    ? closed
      ? (await payableDays(t, { periodId: period.id, personIds: ids })).people
      : (await previewPayableDays(t, { periodId: period.id, personIds: ids }, { now: at })).people
    : [];
  const figuresOf = new Map(figures.map((x) => [x.personId, x]));

  // One set for the whole sheet, the one in force on the last day: cells, totals and legend must
  // speak of the same codes. The attendance screens write each day with its own date's.
  const codes = (await codeSetOn(t, to))?.codes ?? [...DEFAULT_DAY_CODES];

  const taken = ids.length ? await leaveTaken(t, { from, to, personIds: ids, recordedUpTo }) : null;
  const types = await listLeaveTypes(t, { asOf: to, includeInactive: true });
  const category = new Map(types.map((x) => [x.id, x.category]));
  const leaveOn = new Map<string, LeaveDayDetail[]>();
  for (const d of taken?.days ?? []) {
    const key = `${d.personId}|${d.date}`;
    leaveOn.set(key, [
      ...(leaveOn.get(key) ?? []),
      {
        typeCode: d.typeCode,
        category: category.get(d.leaveTypeId) ?? 'custom',
        paid: d.paid,
        milliDays: d.milliDays,
      },
    ]);
  }

  const directory = await loadDirectory(t, ids, from, to);
  const places = new Map(
    (
      await t.tx
        .select({ id: locations.id, name: locations.name, state: locations.stateCode })
        .from(locations)
        .where(eq(locations.orgId, s.actor.orgId))
    ).map((x) => [x.id, x]),
  );
  const tree = new Map(
    (
      await t.tx
        .select({ id: departments.id, name: departments.name, parent: departments.parentId })
        .from(departments)
        .where(eq(departments.orgId, s.actor.orgId))
    ).map((x) => [x.id, x]),
  );
  /** The division is the department at the top of the tree the person's department is in. */
  const divisionOf = (id: string): string => {
    const seen = new Set<string>();
    let at_ = tree.get(id);
    while (at_?.parent && !seen.has(at_.id)) {
      seen.add(at_.id);
      at_ = tree.get(at_.parent) ?? at_;
    }
    return at_?.name ?? '';
  };

  const exits = ids.length
    ? await t.tx
        .select({
          personId: exitCases.personId,
          employmentId: exitCases.employmentId,
          reason: exitCases.reason,
          stage: exitCases.stage,
          raisedOn: exitCases.raisedOn,
          approvedLastDay: exitCases.approvedLastDay,
          proposedLastDay: exitCases.proposedLastDay,
        })
        .from(exitCases)
        .where(
          and(
            eq(exitCases.orgId, s.actor.orgId),
            inArray(exitCases.personId, ids),
            inArray(exitCases.stage, ['pending', 'sent_back', 'approved', 'left']),
          ),
        )
        .orderBy(asc(exitCases.createdAt))
    : [];
  // The current stretch of employment: a move within it is neither a joining nor a new start.
  const joinDates = new Map<string, string>();
  const stretch = new Map<string, Set<string>>();
  if (ids.length) {
    const rows = await t.tx
      .select({
        id: employments.id,
        personId: employments.personId,
        start: employments.startDate,
        continued: employments.continuedByEmploymentId,
      })
      .from(employments)
      .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.personId, ids)))
      .orderBy(asc(employments.startDate));
    const open = new Map<string, boolean>();
    for (const r of rows) {
      if (r.start > to) continue;
      if (!open.get(r.personId)) {
        joinDates.set(r.personId, r.start);
        stretch.set(r.personId, new Set());
      }
      stretch.get(r.personId)!.add(r.id);
      open.set(r.personId, r.continued !== null);
    }
  }

  // A rehired person's earlier exit is not this employment's.
  const exitOf = new Map(
    exits.filter((x) => stretch.get(x.personId)?.has(x.employmentId)).map((x) => [x.personId, x]),
  );

  // Free values: this cycle's, and the latest earlier one of a column that carries over.
  const noteRows = ids.length
    ? await t.tx
        .select()
        .from(statutoryMusterNotes)
        .where(
          and(
            eq(statutoryMusterNotes.orgId, s.actor.orgId),
            inArray(statutoryMusterNotes.personId, ids),
          ),
        )
        .orderBy(asc(statutoryMusterNotes.cycleFrom))
    : [];
  const carries = new Set(
    input.layout.columns.filter((c) => c.source === 'note' && c.carry).map((c) => c.field),
  );

  const confirmerOf = (personId: string): string => {
    const key = state.line.groupOf[personId];
    const group = state.line.groups.find((g) => g.key === key);
    return group?.managerPersonId ? (state.names.get(group.managerPersonId) ?? '') : '';
  };

  // The leave columns are leave's own statement of the cycle, so no two screens differ. It is read
  // only when a column shows it. Unpaid leave holds no balance: it has its own column.
  const unpaidTypes = new Set(types.filter((x) => x.category === 'unpaid').map((x) => x.code));
  const statements =
    ids.length && input.layout.columns.some((c) => BALANCE_SOURCES.has(c.source))
      ? await periodBalances(t, { personIds: ids, from, to, recordedUpTo })
      : [];
  const balances = new Map<string, Balances>(ids.map((id) => [id, emptyBalances()]));
  for (const row of statements) {
    const mine = balances.get(row.personId);
    if (!mine || unpaidTypes.has(row.typeCode)) continue;
    mine.opening[row.typeCode] = row.openingMilli;
    mine.credited[row.typeCode] = row.creditedMilli;
    mine.taken[row.typeCode] = row.takenMilli;
    mine.encashed[row.typeCode] = row.encashedMilli;
    // Lapses, manual changes and give-backs, signed.
    mine.other[row.typeCode] = row.adjustedMilli - row.lapsedMilli;
    mine.closing[row.typeCode] = row.closingMilli;
  }
  // A late arrival's debit reaches the ledger as a change to the balance: it is leave used, not an
  // other change. A give-back stays a change, in the cycle the ledger dates it in, so "used" is
  // never less than nothing.
  const penalties = statements.length
    ? await t.tx
        .select({
          personId: attendanceLateDecisions.personId,
          typeCode: attendanceLateDecisions.leaveTypeCode,
          milli: leaveLedgerEntries.milliDays,
        })
        .from(attendanceLateDecisions)
        .innerJoin(
          leaveLedgerEntries,
          and(
            eq(leaveLedgerEntries.orgId, attendanceLateDecisions.orgId),
            eq(leaveLedgerEntries.sourceType, 'adjustment'),
            eq(leaveLedgerEntries.sourceId, attendanceLateDecisions.leaveAdjustmentId),
          ),
        )
        .where(
          and(
            eq(attendanceLateDecisions.orgId, s.actor.orgId),
            inArray(attendanceLateDecisions.personId, ids),
            gte(leaveLedgerEntries.effectiveOn, from),
            lte(leaveLedgerEntries.effectiveOn, to),
            recordedUpTo ? lte(leaveLedgerEntries.createdAt, recordedUpTo) : undefined,
          ),
        )
    : [];
  for (const x of penalties) {
    const mine = balances.get(x.personId);
    if (!mine || !x.typeCode || !(x.typeCode in mine.opening)) continue;
    // The debit is a negative change.
    mine.taken[x.typeCode] = mine.taken[x.typeCode]! - x.milli;
    mine.other[x.typeCode] = mine.other[x.typeCode]! - x.milli;
  }
  const people: MusterPerson[] = [];
  for (const person of seen) {
    const id = person.personId;
    const figure = figuresOf.get(id);
    const records = new Map((state.records.get(id) ?? []).map((r) => [r.workDate, r]));
    const last = person.employedTo;
    const joined = joinDates.get(id) ?? person.employedFrom;
    const employedOn = (date: string) => date >= joined && (last === null || date <= last);
    let present = 0;
    let absentBlank = 0;
    const days = dates.map((date) => {
      if (!employedOn(date)) return null;
      const record = records.get(date);
      const dayLeave = leaveOn.get(`${id}|${date}`) ?? [];
      // Approved leave shows where the record does not say it: a day off the leave counted (a
      // sandwiched weekly off) and a day not yet recorded. So the grid and "leave used" agree.
      const asLeave = () => {
        const full = dayLeave.reduce((n, l) => n + l.milliDays, 0) >= 1000;
        const day = full
          ? { status: 'on_leave', flags: [] }
          : { status: 'present', flags: ['half_day_leave'] };
        return codeForDay(codes, day, dayLeave)?.code ?? null;
      };
      // A day still running or to come says nothing yet.
      if (!record || date > today || record.flags.includes('not_in_yet')) {
        if (dayLeave.length) return asLeave();
        if (!record && date < today) absentBlank += 1;
        return null;
      }
      const off = record.status === 'weekly_off' || record.status === 'holiday';
      if (off && dayLeave.length && !record.flags.some((f) => f.startsWith('worked_on_')))
        return asLeave();
      present += presentOf(record.status, record.flags);
      if (record.status === 'absent') absentBlank += 1;
      // A half day is half worked at most: the other half, unless it is leave, was not; with half a
      // day of leave and nothing worked, the second half was not either.
      else if (record.status === 'half_day') absentBlank += 0.5;
      return codeForDay(codes, record, dayLeave)?.code ?? null;
    });

    const exit = exitOf.get(id);
    // Shown only for someone who is leaving: the exit's last day, or an end date inside the cycle.
    const lastDay = exit
      ? (exit.approvedLastDay ?? exit.proposedLastDay)
      : last !== null && last <= to
        ? last
        : null;
    let status: MusterStatus = 'live';
    if (joined > today) status = 'not_joined';
    else if (exit?.reason === 'resignation') status = 'resigned';
    else if (exit?.reason === 'end_of_contract') status = 'contract_end';
    else if (last !== null && last < today) status = 'left';

    const seatDate = last !== null && last < to ? last : to;
    const seat =
      directory.seatOf(id, seatDate) ?? directory.seatOf(id, joined > from ? joined : from);
    const place = seat?.locationId ? places.get(seat.locationId) : undefined;

    let unpaid = 0;
    for (const d of taken?.days ?? [])
      if (d.personId === id && !d.paid) unpaid += d.milliDays / 1000;
    const balance = balances.get(id) ?? emptyBalances();
    // Approved leave dated outside the employment has no cell on the grid, so it is not "used":
    // what it took from a balance shows as an other change, and the sheet says so.
    let outsideEmployment = 0;
    for (const d of taken?.days ?? []) {
      if (d.personId !== id || employedOn(d.date) || !(d.typeCode in balance.opening)) continue;
      outsideEmployment += d.milliDays;
      balance.taken[d.typeCode] = balance.taken[d.typeCode]! - d.milliDays;
      balance.other[d.typeCode] = balance.other[d.typeCode]! - d.milliDays;
    }

    const notes: Record<string, string> = {};
    for (const n of noteRows) {
      if (n.personId !== id || n.cycleFrom > from) continue;
      if (n.cycleFrom === from || carries.has(n.field)) notes[n.field] = n.value;
    }

    people.push({
      personId: id,
      employeeCode: person.employeeCode ?? '',
      name: person.fullName,
      status,
      joinedOn: joined >= from && joined <= to ? joined : null,
      lastDay,
      resignedOn: exit?.reason === 'resignation' ? exit.raisedOn : null,
      division: seat ? divisionOf(seat.departmentId) : '',
      department: person.department ?? '',
      location: place?.name ?? '',
      state: place?.state ?? '',
      reportingManager: confirmerOf(id),
      days,
      present,
      absentBlank,
      leaveWithoutPay: unpaid,
      payrollDays: figure ? figure.milli.daysEmployed / 1000 : 0,
      lopDays: figure ? figure.milli.lop / 1000 : 0,
      payableDays: figure ? figure.milli.paidDays / 1000 : 0,
      ...balance,
      encashed: input.encashmentFor?.has(id) ? balance.encashed : null,
      outsideEmployment,
      notes,
    });
  }
  people.sort(
    (a, b) => a.employeeCode.localeCompare(b.employeeCode) || a.name.localeCompare(b.name),
  );

  return {
    data: {
      entityName: input.entityName,
      from,
      to,
      dates,
      provisional: !closed,
      legend: legendOf(codes),
      people,
    },
    period: { id: period.id, from, to, status: period.status },
    codes: codes.map((c) => c.code),
  };
}
