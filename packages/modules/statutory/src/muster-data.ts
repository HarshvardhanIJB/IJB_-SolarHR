import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  departments,
  employments,
  exitCases,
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
import { leaveTaken, ledgerFor, listLeaveTypes } from '@solarhr/module-leave';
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
 * The rows of a company muster, read from what the other modules store: everyone employed in the
 * attendance cycle (whether or not a pay run exists), their daily records shown in the company's
 * codes, their leave balances from the ledger, and the payable days and loss of pay exactly as
 * period close has them (worked out now while the period is open, its stored snapshot once closed).
 * The caller has been checked for the muster permission on the legal entity; reads are the system's.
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

export async function musterData(
  s: ScopedSession,
  input: { legalEntityId: string; entityName: string; periodId: string; layout: MusterLayout },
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

  const state = await loadPeriodState(t, period, at);
  const ids = state.people.map((x) => x.personId);
  const figures = ids.length
    ? closed
      ? (await payableDays(t, { periodId: period.id })).people
      : (await previewPayableDays(t, { periodId: period.id }, { now: at })).people
    : [];
  const figuresOf = new Map(figures.map((x) => [x.personId, x]));

  const set = await codeSetOn(t, to);
  const codes = set?.codes ?? [...DEFAULT_DAY_CODES];

  const taken = ids.length ? await leaveTaken(t, { from, to, personIds: ids }) : null;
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

  // Balances are read only for the columns that show them: each is a person's ledger.
  const balanceColumns = input.layout.columns.filter(
    (c) => c.source === 'leave_opening' || c.source === 'leave_closing',
  );
  const everyType = balanceColumns.some((c) => !c.leaveTypes?.length);
  const wantedCodes = new Set(balanceColumns.flatMap((c) => c.leaveTypes ?? []));
  const balanceTypes = balanceColumns.length
    ? types.filter((x) => x.category !== 'unpaid' && (everyType || wantedCodes.has(x.code)))
    : [];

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
  const exitOf = new Map(exits.map((x) => [x.personId, x]));
  const joinDates = new Map<string, string>();
  if (ids.length) {
    // The first day of the current stretch of employment (a move within it is not a joining).
    const rows = await t.tx
      .select({
        personId: employments.personId,
        start: employments.startDate,
        end: employments.endDate,
        continued: employments.continuedByEmploymentId,
      })
      .from(employments)
      .where(and(eq(employments.orgId, s.actor.orgId), inArray(employments.personId, ids)))
      .orderBy(asc(employments.startDate));
    const open = new Map<string, boolean>();
    for (const r of rows) {
      if (r.start > to) continue;
      if (!open.get(r.personId)) joinDates.set(r.personId, r.start);
      open.set(r.personId, r.continued !== null);
    }
  }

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

  const people: MusterPerson[] = [];
  for (const person of state.people) {
    const id = person.personId;
    const figure = figuresOf.get(id);
    const records = new Map((state.records.get(id) ?? []).map((r) => [r.workDate, r]));
    const last = person.employedTo;
    const employedOn = (date: string) =>
      date >= person.employedFrom && (last === null || date <= last);
    let present = 0;
    let absentBlank = 0;
    const days = dates.map((date) => {
      if (!employedOn(date)) return null;
      const record = records.get(date);
      // A day still running or to come says nothing yet.
      if (!record || date > today || record.flags.includes('not_in_yet')) {
        if (!record && date < today) absentBlank += 1;
        return null;
      }
      present += presentOf(record.status, record.flags);
      if (record.status === 'absent') absentBlank += 1;
      else if (record.status === 'half_day' && !record.flags.includes('half_day_leave'))
        absentBlank += 0.5;
      return codeForDay(codes, record, leaveOn.get(`${id}|${date}`) ?? [])?.code ?? null;
    });

    const exit = exitOf.get(id);
    // Shown only for someone who is leaving: the exit's last day, or an end date inside the cycle.
    const lastDay = exit
      ? (exit.approvedLastDay ?? exit.proposedLastDay)
      : last !== null && last <= to
        ? last
        : null;
    const joined = joinDates.get(id) ?? person.employedFrom;
    let status: MusterStatus = 'live';
    if (joined > today) status = 'not_joined';
    else if (exit?.reason === 'resignation') status = 'resigned';
    else if (exit?.reason === 'end_of_contract') status = 'contract_end';
    else if (last !== null && last < today) status = 'left';

    const seatDate = last !== null && last < to ? last : to;
    const seat =
      directory.seatOf(id, seatDate) ??
      directory.seatOf(id, person.employedFrom > from ? person.employedFrom : from);
    const place = seat?.locationId ? places.get(seat.locationId) : undefined;

    const opening: Record<string, number> = {};
    const closing: Record<string, number> = {};
    for (const type of balanceTypes) {
      const lines = await ledgerFor(t, { personId: id, leaveTypeId: type.id });
      for (const line of lines) {
        if (line.effectiveOn < from)
          opening[type.code] = (opening[type.code] ?? 0) + line.milliDays;
        if (line.effectiveOn <= to) closing[type.code] = (closing[type.code] ?? 0) + line.milliDays;
      }
    }
    const takenBy: Record<string, number> = {};
    let unpaid = 0;
    for (const d of taken?.days ?? []) {
      if (d.personId !== id) continue;
      takenBy[d.typeCode] = (takenBy[d.typeCode] ?? 0) + d.milliDays;
      if (!d.paid) unpaid += d.milliDays / 1000;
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
      opening,
      taken: takenBy,
      closing,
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
