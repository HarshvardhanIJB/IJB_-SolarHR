import { createHash } from 'node:crypto';
import { countingDutyRequests, restDaysOwedTo } from '@solarhr/module-attendance';
import { overtimeClassesOn, personCondition } from '@solarhr/module-people';
import { and, desc, eq, gte, inArray, isNull, lte, ne } from '@solarhr/db/orm';
import {
  approvalAssignments,
  approvalRequests,
  approvalRequestSteps,
  attendanceDutyRequests,
  attendanceRestDays,
  people,
  periodCloseOvertime,
  periodCloseRegisterVerifications,
  periodCloseSnapshots,
  type OvertimeRegisterEntry,
  settlementOvertimeOwed,
  settlements,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  overtimeRulesOn,
  type ScopedSession,
} from '@solarhr/core';
import { now as clockNow } from './clock';
import { AUDIT, OVERTIME_ENTITY } from './constants';
import { can, namesOf, require_, today as orgDate, trustedSession } from './context';
import { lockFor } from './locks';
import { periodClosePermissions as p } from './permissions';
import { periodRow, type PeriodRow } from './periods';
import { policyBook } from './policy';
import { loadPeriodPeople, loadRecords } from './state';
import { statutoryPeriod } from './statutory-overtime';

/*
 * The overtime register of a period: per person and day, the hours, the basis, who approved, the
 * worker's consent and the rest day owed. It is worked out from the records; HR's verification keeps
 * what was verified and goes stale when the register no longer matches. The pay is not here: it is
 * the pay run's, and the exported register joins it.
 */

const DUTY_ENTITY = 'attendance.duty_request';

/**
 * The hash of a register's lines. The fields are put in a fixed order here: what was verified is read
 * back from `jsonb`, which keeps no key order, and must hash as it did when it was written.
 */
export const registerHash = (entries: readonly OvertimeRegisterEntry[]) =>
  createHash('sha256')
    .update(
      JSON.stringify(
        entries.map((e) => [
          e.personId,
          e.date,
          e.normalMinutes,
          e.overtimeMinutes,
          e.statutoryMinutes,
          e.basis,
          e.approvedBy,
          e.consentAt,
          e.restDayDueBy,
          e.restDayTakenOn,
          e.rejected,
        ]),
      ),
    )
    .digest('hex');

/** Who approved each request: the approvals given, and the manager for one they proposed. */
async function approversOf(
  t: ScopedSession,
  requests: readonly { id: string; askedBy: string; createdBy: string | null }[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, Set<string>>();
  const add = (id: string, by: string | null) => {
    if (by) out.set(id, (out.get(id) ?? new Set()).add(by));
  };
  if (requests.length > 0) {
    const rows = await t.tx
      .select({ id: approvalRequests.entityId, by: approvalAssignments.actedBy })
      .from(approvalRequests)
      .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.requestId, approvalRequests.id))
      .innerJoin(
        approvalAssignments,
        eq(approvalAssignments.requestStepId, approvalRequestSteps.id),
      )
      .where(
        and(
          eq(approvalRequests.orgId, t.actor.orgId),
          eq(approvalRequests.entityType, DUTY_ENTITY),
          inArray(
            approvalRequests.entityId,
            requests.map((r) => r.id),
          ),
          eq(approvalRequestSteps.round, approvalRequests.round),
          eq(approvalAssignments.status, 'approved'),
        ),
      );
    for (const row of rows) add(row.id, row.by);
    for (const r of requests) if (r.askedBy === 'manager') add(r.id, r.createdBy);
  }
  return new Map([...out].map(([id, by]) => [id, [...by].sort()]));
}

/**
 * The register's lines, in a stable order: the hours counted for pay and, for someone eligible, the
 * statutory count beside them, with a week's weekly-basis top-up on the last day of the week. An
 * exempt person has none.
 */
export async function registerEntries(
  t: ScopedSession,
  period: PeriodRow,
  today: string,
  at: Date,
): Promise<OvertimeRegisterEntry[]> {
  const orgId = t.actor.orgId;
  const { people: periodPeople } = await loadPeriodPeople(t, period, today);
  const ids = periodPeople.map((x) => x.personId);
  if (ids.length === 0) return [];
  const records = await loadRecords(t, period, ids, today, at);
  const classes = await overtimeClassesOn(t.tx, orgId, ids, period.fromDate, {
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
          records,
          new Map(periodPeople.map((x) => [x.personId, x.employedTo])),
        )
      : null;
  // Only rows waiting, approved or rejected say anything of the month: a withdrawn one does not.
  const counted = await t.tx
    .select({
      personId: periodCloseOvertime.personId,
      days: periodCloseOvertime.days,
      status: periodCloseOvertime.status,
    })
    .from(periodCloseOvertime)
    .where(
      and(
        eq(periodCloseOvertime.orgId, orgId),
        eq(periodCloseOvertime.periodId, period.id),
        inArray(periodCloseOvertime.status, ['pending', 'approved', 'rejected']),
        inArray(periodCloseOvertime.personId, ids),
      ),
    );
  const approvals = await countingDutyRequests(t, ids, period.fromDate, period.toDate);
  const requests = await t.tx
    .select()
    .from(attendanceDutyRequests)
    .where(
      and(
        eq(attendanceDutyRequests.orgId, orgId),
        inArray(attendanceDutyRequests.personId, ids),
        eq(attendanceDutyRequests.status, 'approved'),
        gte(attendanceDutyRequests.workDate, period.fromDate),
        lte(attendanceDutyRequests.workDate, period.toDate),
      ),
    );
  const approvers = await approversOf(t, requests);
  const given = await t.tx
    .select()
    .from(attendanceRestDays)
    .where(
      and(
        eq(attendanceRestDays.orgId, orgId),
        inArray(attendanceRestDays.personId, ids),
        isNull(attendanceRestDays.cancelledAt),
        gte(attendanceRestDays.workedOn, period.fromDate),
        lte(attendanceRestDays.workedOn, period.toDate),
      ),
    );
  const owed = await restDaysOwedTo(t, eligible, { now: at });

  const entries: OvertimeRegisterEntry[] = [];
  for (const personId of [...ids].sort()) {
    const classed = classes.get(personId)?.overtimeClass ?? null;
    if (classed === 'exempt') continue;
    const person = statutory?.people.get(personId);
    const work = person?.result;
    const byStatute = new Map<string, { minutes: number; basis: 'daily' | 'weekly' }>();
    for (const day of work?.days ?? [])
      byStatute.set(day.date, { minutes: day.minutes, basis: 'daily' });
    for (const week of work?.weeks ?? []) {
      const day = week.paidOn;
      if (week.topUpMinutes === 0 || day > period.toDate || day < period.fromDate) continue;
      const own = byStatute.get(day)?.minutes ?? 0;
      byStatute.set(day, { minutes: own + week.topUpMinutes, basis: 'weekly' });
    }
    const isRejected = counted.some((r) => r.personId === personId && r.status === 'rejected');
    const binds = Boolean(person?.figures.statutoryFloor || person?.figures.statutoryHours);
    const company = new Map<string, number>();
    for (const row of counted.filter((r) => r.personId === personId))
      for (const day of row.days)
        if (day.countedMinutes > 0) company.set(day.date, day.countedMinutes);
    // A weekly off or holiday worked with approval has a line even with no overtime of its own: the
    // rest day it earns is part of the register.
    const offDays = person
      ? requests
          .filter(
            (q) =>
              q.personId === personId &&
              q.kind === 'off_day' &&
              (records.get(personId)?.find((d) => d.workDate === q.workDate)?.workedMinutes ?? 0) >
                0,
          )
          .map((q) => q.workDate)
      : [];
    const dates = [...new Set([...company.keys(), ...byStatute.keys(), ...offDays])].sort();
    for (const date of dates) {
      const statute = byStatute.get(date);
      const paid = isRejected
        ? 0
        : person?.figures.statutoryHours
          ? (statute?.minutes ?? 0)
          : (company.get(date) ?? 0);
      const record = records.get(personId)?.find((r) => r.workDate === date);
      const worked = record?.workedMinutes ?? 0;
      const kind = !record || record.dayType === 'working' ? 'overtime' : 'off_day';
      const counting = approvals.get(`${personId}|${date}|${kind}`);
      const request = counting ? requests.find((r) => r.id === counting.id) : undefined;
      const rest = given.find((r) => r.personId === personId && r.workedOn === date);
      entries.push({
        personId,
        date,
        normalMinutes: Math.max(0, worked - paid),
        overtimeMinutes: paid,
        statutoryMinutes: person ? (statute?.minutes ?? 0) : null,
        basis: statute?.basis ?? null,
        approvedBy: request ? (approvers.get(request.id)?.join(',') ?? null) : null,
        consentAt: request?.consentAt?.toISOString() ?? null,
        restDayDueBy:
          owed.find((o) => o.personId === personId && o.workedOn === date)?.dueBy ?? null,
        restDayTakenOn: rest?.takenOn ?? null,
        rejected: isRejected && (company.has(date) || (binds && byStatute.has(date))),
      });
    }
  }
  return entries;
}

export interface RegisterVerification {
  byName: string;
  at: string;
  /** The register has changed since: it has to be verified again. */
  stale: boolean;
}

/**
 * A period's lines: the ones kept when it closed, never rebuilt from today's records or people; for
 * a period still open (or closed before registers were kept), worked out from the records.
 *
 * `kept` is what a verification is measured against. `shown` is what is read: the same, but with
 * each rest day as it stands now, since one is normally given after its month has closed.
 */
async function linesOf(
  t: ScopedSession,
  period: PeriodRow,
  today: string,
  at: Date,
): Promise<{ kept: OvertimeRegisterEntry[]; shown: OvertimeRegisterEntry[] }> {
  if (period.status === 'closed') {
    const [snapshot] = await t.tx
      .select({ register: periodCloseSnapshots.overtimeRegister })
      .from(periodCloseSnapshots)
      .where(
        and(
          eq(periodCloseSnapshots.orgId, t.actor.orgId),
          eq(periodCloseSnapshots.periodId, period.id),
          eq(periodCloseSnapshots.version, period.currentVersion),
        ),
      );
    const kept = snapshot?.register;
    if (kept) return { kept, shown: await withRestDaysNow(t, kept, at) };
  }
  const entries = await registerEntries(t, period, today, at);
  return { kept: entries, shown: entries };
}

/** The same lines with the rest day of each as it is today: given (and when), or still due. */
async function withRestDaysNow(
  t: ScopedSession,
  entries: readonly OvertimeRegisterEntry[],
  at: Date,
): Promise<OvertimeRegisterEntry[]> {
  const ids = [...new Set(entries.map((e) => e.personId))];
  if (ids.length === 0) return [];
  const given = await t.tx
    .select()
    .from(attendanceRestDays)
    .where(
      and(
        eq(attendanceRestDays.orgId, t.actor.orgId),
        inArray(attendanceRestDays.personId, ids),
        isNull(attendanceRestDays.cancelledAt),
      ),
    );
  const owed = await restDaysOwedTo(t, ids, { now: at });
  return entries.map((e) => {
    const mine = (x: { personId: string; workedOn: string }) =>
      x.personId === e.personId && x.workedOn === e.date;
    const takenOn = given.find(mine)?.takenOn ?? null;
    return {
      ...e,
      restDayTakenOn: takenOn,
      // A date kept at close stays the date it was due by.
      restDayDueBy: takenOn ? null : (e.restDayDueBy ?? owed.find(mine)?.dueBy ?? null),
    };
  });
}

async function verificationOf(
  t: ScopedSession,
  periodId: string,
  entries: readonly OvertimeRegisterEntry[],
): Promise<RegisterVerification | null> {
  const [row] = await t.tx
    .select()
    .from(periodCloseRegisterVerifications)
    .where(
      and(
        eq(periodCloseRegisterVerifications.orgId, t.actor.orgId),
        eq(periodCloseRegisterVerifications.periodId, periodId),
      ),
    )
    .orderBy(desc(periodCloseRegisterVerifications.createdAt))
    .limit(1);
  if (!row) return null;
  const stale = row.hash !== registerHash(entries);
  const [who] = await t.tx
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), eq(people.userId, row.verifiedBy)));
  return { byName: who?.name ?? '', at: row.createdAt.toISOString(), stale };
}

/**
 * Whose overtime holds the close: everyone in the register while the company requires it verified
 * and the latest verification is missing or out of date. Nobody otherwise.
 */
export async function registerWaits(
  t: ScopedSession,
  period: PeriodRow,
  today: string,
  at: Date,
): Promise<string[]> {
  const rules = await overtimeRulesOn(t.tx, t.actor.orgId, period.fromDate);
  if (!rules.registerRequired) return [];
  const entries = await registerEntries(t, period, today, at);
  if (entries.length === 0) return [];
  const verification = await verificationOf(t, period.id, entries);
  if (verification && !verification.stale) return [];
  return [...new Set(entries.map((e) => e.personId))];
}

export type RegisterLine = Omit<OvertimeRegisterEntry, 'approvedBy'> & {
  name: string;
  approvedByNames: string[];
  /** Left out of this month's pay by a settlement, and paid after exit. */
  paidAfterExit: boolean;
};

export interface OvertimeRegisterView {
  lines: RegisterLine[];
  verification: RegisterVerification | null;
  /** The reader may verify this register: the right, the scope, and nothing of their own in it. */
  canVerify: boolean;
  required: boolean;
  /** What is shown: sent back on verifying, so that nothing is verified unseen. */
  hash: string;
}

/** Who decided any of the period's monthly overtime figures. */
async function figureDeciders(t: ScopedSession, periodId: string): Promise<Set<string>> {
  const rows = await t.tx
    .select({ by: approvalAssignments.actedBy })
    .from(approvalRequests)
    .innerJoin(periodCloseOvertime, eq(periodCloseOvertime.id, approvalRequests.entityId))
    .innerJoin(approvalRequestSteps, eq(approvalRequestSteps.requestId, approvalRequests.id))
    .innerJoin(approvalAssignments, eq(approvalAssignments.requestStepId, approvalRequestSteps.id))
    .where(
      and(
        eq(approvalRequests.orgId, t.actor.orgId),
        eq(approvalRequests.entityType, OVERTIME_ENTITY),
        eq(periodCloseOvertime.periodId, periodId),
        ne(approvalAssignments.status, 'pending'),
      ),
    );
  return new Set(rows.flatMap((row) => (row.by ? [row.by] : [])));
}

/** Why the reader may not verify a register; null when they may. */
async function whyNotVerify(
  s: ScopedSession,
  entries: readonly OvertimeRegisterEntry[],
  periodId: string,
): Promise<'scope' | 'own' | 'approved' | null> {
  if (!can(s, p['period.overtime.verify'])) return 'scope';
  const inScope = await personCondition(s, p['period.overtime.verify']);
  const ids = [...new Set(entries.map((e) => e.personId))];
  if (ids.length === 0) return null;
  const rows = await s.tx
    .select({ id: people.id, userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, ids), inScope));
  if (rows.length !== ids.length) return 'scope';
  const me = s.actor.userId;
  if (!me || rows.some((r) => r.userId === me)) return 'own';
  if (entries.some((e) => e.approvedBy?.split(',').includes(me))) return 'approved';
  if ((await figureDeciders(trustedSession(s), periodId)).has(me)) return 'approved';
  return null;
}

/** Whose extra work of this month a settlement left to be paid after exit. */
async function owedAfterExit(t: ScopedSession, period: PeriodRow): Promise<Set<string>> {
  const rows = await t.tx
    .select({ personId: settlementOvertimeOwed.personId })
    .from(settlementOvertimeOwed)
    .innerJoin(settlements, eq(settlements.id, settlementOvertimeOwed.settlementId))
    .where(
      and(
        eq(settlementOvertimeOwed.orgId, t.actor.orgId),
        eq(settlementOvertimeOwed.legalEntityId, period.legalEntityId),
        eq(settlementOvertimeOwed.periodFrom, period.fromDate),
        inArray(settlements.status, ['approved', 'paid']),
      ),
    );
  return new Set(rows.map((r) => r.personId));
}

/** Entries with the names a reader sees. */
async function named(
  t: ScopedSession,
  entries: readonly OvertimeRegisterEntry[],
  period: PeriodRow,
): Promise<RegisterLine[]> {
  const after = await owedAfterExit(t, period);
  const names = await namesOf(
    t,
    entries.map((e) => e.personId),
  );
  const userIds = [...new Set(entries.flatMap((e) => e.approvedBy?.split(',') ?? []))];
  const approverNames = new Map(
    userIds.length === 0
      ? []
      : (
          await t.tx
            .select({ userId: people.userId, name: people.fullName })
            .from(people)
            .where(and(eq(people.orgId, t.actor.orgId), inArray(people.userId, userIds)))
        ).map((r) => [r.userId!, r.name]),
  );
  return entries
    .map(({ approvedBy, ...e }) => ({
      ...e,
      name: names.get(e.personId) ?? '',
      paidAfterExit: after.has(e.personId),
      approvedByNames: (approvedBy?.split(',') ?? []).map((id) => approverNames.get(id) ?? ''),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.date.localeCompare(b.date));
}

/** A period's overtime register for the people the reader may see. Needs `period.overtime.read`. */
export async function overtimeRegister(
  s: ScopedSession,
  input: { periodId: string },
  options: { now?: Date } = {},
): Promise<OvertimeRegisterView> {
  require_(s, p['period.overtime.read']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  const { kept, shown } = await linesOf(t, period, await orgDate(s, at), at);
  const visible = new Set(
    (
      await s.tx
        .select({ id: people.id })
        .from(people)
        .where(await personCondition(s, p['period.overtime.read']))
    ).map((r) => r.id),
  );
  const rules = await overtimeRulesOn(t.tx, s.actor.orgId, period.fromDate);
  // The statutory count is for HR. Anyone else reads the hours counted for pay, and rest days.
  const hr = can(s, p['period.overtime.verify']);
  const readable = shown
    .filter((e) => visible.has(e.personId))
    .filter((e) => hr || e.overtimeMinutes > 0 || e.rejected || e.restDayDueBy || e.restDayTakenOn)
    .map((e) => (hr ? e : { ...e, statutoryMinutes: null, basis: null }));
  return {
    lines: await named(t, readable, period),
    verification: await verificationOf(t, period.id, kept),
    canVerify: period.status !== 'closed' && (await whyNotVerify(s, kept, period.id)) === null,
    required: rules.registerRequired,
    hash: registerHash(kept),
  };
}

/**
 * The register a closed period's pay is reported with, as the close kept it, and what HR's
 * verification says of it: a month closed over a register changed since says so. Needs
 * `period.snapshot.read`.
 */
export async function closedOvertimeRegister(
  s: ScopedSession,
  input: { periodId: string },
  options: { now?: Date } = {},
): Promise<{ lines: RegisterLine[]; verification: RegisterVerification | null }> {
  require_(s, p['period.snapshot.read']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  const { kept, shown } = await linesOf(t, period, await orgDate(s, at), at);
  return {
    lines: await named(t, shown, period),
    verification: await verificationOf(t, period.id, kept),
  };
}

/**
 * HR verifies a period's register as they were shown it: never one that has changed since, holds their
 * own overtime or extra work they approved, and not once the period is closed. Needs
 * `period.overtime.verify`.
 */
export async function verifyOvertimeRegister(
  s: ScopedSession,
  input: { periodId: string; hash: string },
  options: { now?: Date } = {},
): Promise<void> {
  require_(s, p['period.overtime.verify']);
  const at = options.now ?? clockNow();
  const t = trustedSession(s);
  const period = await periodRow(s, input.periodId);
  await lockFor(t, `period_close:overtime:${period.id}`);
  if (period.status === 'closed') throw new ConflictError('errors.periodClose.periodClosed');
  const entries = await registerEntries(t, period, await orgDate(s, at), at);
  if (entries.length === 0) throw new ConflictError('errors.periodClose.registerEmpty');
  const why = await whyNotVerify(s, entries, period.id);
  if (why === 'scope') throw new AccessDeniedError();
  if (why === 'own') throw new ConflictError('errors.periodClose.registerOwn');
  if (why === 'approved') throw new ConflictError('errors.periodClose.registerApprover');
  if (input.hash !== registerHash(entries))
    throw new ConflictError('errors.periodClose.registerChanged');
  const [row] = await t.tx
    .insert(periodCloseRegisterVerifications)
    .values({
      orgId: s.actor.orgId,
      periodId: period.id,
      verifiedBy: s.actor.userId!,
      entries,
      hash: registerHash(entries),
      createdAt: at,
    })
    .returning({ id: periodCloseRegisterVerifications.id });
  await s.audit({
    action: 'period_close.register.verify',
    entityType: AUDIT.register,
    entityId: row!.id,
    after: { periodId: period.id, lines: entries.length },
  });
}
