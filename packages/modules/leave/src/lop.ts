import { and, asc, desc, eq, gte, inArray, lte, sql } from '@solarhr/db/orm';
import { leaveLossOfPay, leaveRequests, leaveTypeVersions, leaveTypes, people } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { assertPeriodOpen, dailyRecords, loadDirectory } from '@solarhr/module-attendance';
import { requestsAsRecorded } from './as-recorded';
import { AUDIT } from './constants';
import { leavePermissions as p } from './permissions';
import { orgToday, requireVisiblePerson, trustedSession } from './person';
import { lossOfPayResource, requestsResource } from './resources';
import { addDays, daysStillTaken, isDate, MILLI_PER_DAY, MILLI_PER_HALF } from './pure';

/*
 * Loss of pay (LVE-08). Unpaid leave and absences HR converts become dated entries in an append-only
 * register. A later correction is a reversal that points at the original entry and counts on the day
 * the correction is made, which is in an open period even when the original day is closed; entries
 * for a closed day are refused. Period close and payroll read the register through `lossOfPay`.
 */

export type LossOfPayRow = typeof leaveLossOfPay.$inferSelect;

const RANGE_MAX_DAYS = 400;
/** Further than any run of days off between two requests. */
const SANDWICH_REACH_DAYS = 31;

function checkRange(from: string, to: string): void {
  if (!isDate(from) || !isDate(to) || to < from) throw new RangeError('errors.leave.badRange');
  if (
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 >
    RANGE_MAX_DAYS
  ) {
    throw new RangeError('errors.leave.rangeTooLong');
  }
}

/** Two writers for one person's date wait for each other, so neither passes the one-day limit. */
async function lockLossOfPay(t: ScopedSession, personId: string): Promise<void> {
  await t.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'leave:lop:' + personId}, 0))`,
  );
}

/**
 * What a date can still lose once unpaid leave of `milli` is approved for it: a date never loses more
 * than one day of pay, so the leave records only what tops the date up to it. A penalty or converted
 * absence already there stays as it is, and stays when the leave is cancelled.
 */
async function roomOn(
  t: ScopedSession,
  input: { personId: string; date: string; milli: number },
): Promise<number> {
  const rows = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, t.actor.orgId),
        eq(leaveLossOfPay.personId, input.personId),
        eq(leaveLossOfPay.workDate, input.date),
      ),
    );
  const taken = rows.reduce((sum, e) => sum + (e.kind === 'entry' ? e.milliDays : -e.milliDays), 0);
  return Math.max(0, Math.min(input.milli, MILLI_PER_DAY - taken));
}

/**
 * A penalty or converted absence gone, the unpaid leave approved for that date records what it was
 * cut by. Dated with the reversal, so the two meet in the same period.
 */
async function restoreUnpaidLeave(
  t: ScopedSession,
  gone: LossOfPayRow,
  input: { effectiveOn: string; createdBy: string | null },
): Promise<void> {
  const requests = await t.tx
    .select({ r: leaveRequests })
    .from(leaveRequests)
    .innerJoin(leaveTypeVersions, eq(leaveTypeVersions.id, leaveRequests.leaveTypeVersionId))
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, gone.personId),
        eq(leaveRequests.status, 'approved'),
        eq(leaveTypeVersions.paid, false),
        lte(leaveRequests.fromDate, gone.workDate),
        gte(leaveRequests.toDate, gone.workDate),
      ),
    );
  for (const { r } of requests) {
    if (r.effectiveTo !== null && gone.workDate > r.effectiveTo) continue;
    const day = r.breakdown.find((d) => d.date === gone.workDate);
    if (!day || day.milliDays <= 0) continue;
    const own = await t.tx
      .select()
      .from(leaveLossOfPay)
      .where(
        and(
          eq(leaveLossOfPay.orgId, t.actor.orgId),
          eq(leaveLossOfPay.requestId, r.id),
          eq(leaveLossOfPay.workDate, gone.workDate),
        ),
      );
    const recorded = own.reduce(
      (sum, e) => sum + (e.kind === 'entry' ? e.milliDays : -e.milliDays),
      0,
    );
    const milliDays = await roomOn(t, {
      personId: gone.personId,
      date: gone.workDate,
      milli: day.milliDays - recorded,
    });
    if (milliDays <= 0) continue;
    const [row] = await t.tx
      .insert(leaveLossOfPay)
      .values({
        orgId: t.actor.orgId,
        personId: gone.personId,
        kind: 'entry',
        source: 'unpaid_leave',
        workDate: gone.workDate,
        milliDays,
        effectiveOn: input.effectiveOn,
        requestId: r.id,
        ref: `topup:${gone.id}:${r.id}`,
        legalEntityId: r.legalEntityId,
        departmentId: r.departmentId,
        createdBy: input.createdBy,
      })
      .returning({ id: leaveLossOfPay.id });
    await t.audit({
      action: 'leave.loss_of_pay.entry',
      entityType: AUDIT.lossOfPay,
      entityId: row!.id,
      after: {
        personId: gone.personId,
        workDate: gone.workDate,
        milliDays,
        source: 'unpaid_leave',
      },
    });
  }
}

/** One entry per counted day of an approved unpaid request. A repeated call adds nothing. */
export async function recordLeaveLossOfPay(
  t: ScopedSession,
  request: {
    id: string;
    personId: string;
    breakdown: { date: string; milliDays: number }[];
    legalEntityId: string | null;
    departmentId: string | null;
  },
  createdBy: string | null,
): Promise<number> {
  const days = request.breakdown.filter((d) => d.milliDays > 0);
  await lockLossOfPay(t, request.personId);
  const mine = await t.tx
    .select({ date: leaveLossOfPay.workDate })
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, t.actor.orgId),
        eq(leaveLossOfPay.requestId, request.id),
        eq(leaveLossOfPay.kind, 'entry'),
      ),
    );
  const recorded = new Set(mine.map((x) => x.date));
  let added = 0;
  for (const day of days) {
    if (recorded.has(day.date)) continue;
    const milliDays = await roomOn(t, {
      personId: request.personId,
      date: day.date,
      milli: day.milliDays,
    });
    if (milliDays === 0) continue;
    const inserted = await t.tx
      .insert(leaveLossOfPay)
      .values({
        orgId: t.actor.orgId,
        personId: request.personId,
        kind: 'entry',
        source: 'unpaid_leave',
        workDate: day.date,
        milliDays,
        effectiveOn: day.date,
        requestId: request.id,
        legalEntityId: request.legalEntityId,
        departmentId: request.departmentId,
        createdBy,
      })
      .onConflictDoNothing()
      .returning({ id: leaveLossOfPay.id });
    if (inserted[0]) {
      added += 1;
      await t.audit({
        action: 'leave.loss_of_pay.entry',
        entityType: AUDIT.lossOfPay,
        entityId: inserted[0].id,
        after: {
          personId: request.personId,
          workDate: day.date,
          milliDays,
          source: 'unpaid_leave',
        },
      });
    }
  }
  return added;
}

/** Reverses the not yet reversed loss-of-pay entries of a request from a date on, dated `effectiveOn`. */
export async function reverseRequestLossOfPay(
  t: ScopedSession,
  input: {
    requestId: string;
    fromDate: string;
    effectiveOn: string;
    createdBy: string | null;
    reason: string;
  },
): Promise<number> {
  const entries = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, t.actor.orgId),
        eq(leaveLossOfPay.requestId, input.requestId),
        eq(leaveLossOfPay.kind, 'entry'),
        gte(leaveLossOfPay.workDate, input.fromDate),
      ),
    );
  let reversed = 0;
  for (const entry of entries) {
    if (await insertReversal(t, entry, input.effectiveOn, input.createdBy, input.reason))
      reversed += 1;
  }
  return reversed;
}

/** Reverses the loss-of-pay entries of a request on the named dates, dated `effectiveOn`. */
export async function reverseLossOfPayDays(
  t: ScopedSession,
  input: {
    requestId: string;
    dates: readonly string[];
    effectiveOn: string;
    createdBy: string | null;
    reason: string;
  },
): Promise<number> {
  if (input.dates.length === 0) return 0;
  const entries = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, t.actor.orgId),
        eq(leaveLossOfPay.requestId, input.requestId),
        eq(leaveLossOfPay.kind, 'entry'),
        inArray(leaveLossOfPay.workDate, [...input.dates]),
      ),
    );
  let reversed = 0;
  for (const entry of entries) {
    if (await insertReversal(t, entry, input.effectiveOn, input.createdBy, input.reason))
      reversed += 1;
  }
  return reversed;
}

async function insertReversal(
  t: ScopedSession,
  entry: LossOfPayRow,
  effectiveOn: string,
  createdBy: string | null,
  reason: string | null,
): Promise<boolean> {
  const inserted = await t.tx
    .insert(leaveLossOfPay)
    .values({
      orgId: t.actor.orgId,
      personId: entry.personId,
      kind: 'reversal',
      source: entry.source,
      workDate: entry.workDate,
      milliDays: entry.milliDays,
      effectiveOn,
      requestId: entry.requestId,
      reversesId: entry.id,
      reason,
      legalEntityId: entry.legalEntityId,
      departmentId: entry.departmentId,
      createdBy,
    })
    .onConflictDoNothing()
    .returning({ id: leaveLossOfPay.id });
  if (!inserted[0]) return false;
  await t.audit({
    action: 'leave.loss_of_pay.reversal',
    entityType: AUDIT.lossOfPay,
    entityId: inserted[0].id,
    after: { reverses: entry.id, personId: entry.personId, workDate: entry.workDate, effectiveOn },
  });
  return true;
}

/** Turns an absence into loss of pay (a half day for a half-day absence). Needs `leave.lop.manage`. */
export async function convertAbsenceToLossOfPay(
  s: ScopedSession,
  input: { personId: string; date: string; reason: string },
  options: { now?: Date } = {},
): Promise<LossOfPayRow> {
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.leave.reasonLength');
  if (!isDate(input.date)) throw new ValidationError('errors.leave.badDate');
  await requireVisiblePerson(s, input.personId, p['leave.lop.manage']);
  const t = trustedSession(s);
  const today = await orgToday(s, options.now);
  if (input.date > today) throw new ValidationError('errors.leave.badDate');
  await assertPeriodOpen(t, { personId: input.personId, date: input.date });
  await lockLossOfPay(t, input.personId);
  const [record] = await dailyRecords(t, {
    personIds: [input.personId],
    from: input.date,
    to: input.date,
  });
  const milli =
    record?.status === 'absent'
      ? MILLI_PER_DAY
      : record?.status === 'half_day'
        ? MILLI_PER_HALF
        : 0;
  if (milli === 0) throw new ConflictError('errors.leave.notAbsent');
  const existing = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, s.actor.orgId),
        eq(leaveLossOfPay.personId, input.personId),
        eq(leaveLossOfPay.workDate, input.date),
      ),
    );
  const net = existing.reduce(
    (sum, e) => sum + (e.kind === 'entry' ? e.milliDays : -e.milliDays),
    0,
  );
  if (net > 0) throw new ConflictError('errors.leave.alreadyLossOfPay');
  const seat = (await loadDirectory(t, [input.personId], input.date, input.date)).seatOf(
    input.personId,
    input.date,
  );
  const [row] = await t.tx
    .insert(leaveLossOfPay)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      kind: 'entry',
      source: 'absence',
      workDate: input.date,
      milliDays: milli,
      effectiveOn: input.date,
      reason,
      legalEntityId: seat?.legalEntityId ?? null,
      departmentId: seat?.departmentId ?? null,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'leave.loss_of_pay.entry',
    entityType: AUDIT.lossOfPay,
    entityId: row!.id,
    after: { personId: input.personId, workDate: input.date, milliDays: milli, source: 'absence' },
  });
  return row!;
}

/**
 * Loss of pay as a penalty, for a day the person may well have worked (late arrivals when there is no
 * casual leave left to take). `ref` is the caller's own reference: a repeat with it returns the entry
 * already made and adds nothing. Needs `leave.lop.manage`; never for oneself; the day's period must be
 * open; a day never loses more than one day of pay. Reversed like any other entry.
 */
export async function recordPenaltyLossOfPay(
  s: ScopedSession,
  input: { personId: string; date: string; milliDays: number; reason: string; ref: string },
  options: { now?: Date } = {},
): Promise<LossOfPayRow> {
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.leave.reasonLength');
  if (!isDate(input.date)) throw new ValidationError('errors.leave.badDate');
  if (!Number.isInteger(input.milliDays) || input.milliDays <= 0 || input.milliDays > MILLI_PER_DAY)
    throw new ValidationError('errors.leave.badPenaltyDays');
  const ref = input.ref.trim();
  if (ref.length === 0 || ref.length > 200) throw new ValidationError('errors.leave.badRef');
  await requireVisiblePerson(s, input.personId, p['leave.lop.manage']);
  const t = trustedSession(s);
  const [person] = await t.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, input.personId)));
  if (s.actor.userId && person?.userId === s.actor.userId) throw new AccessDeniedError();
  await lockLossOfPay(t, input.personId);
  const [made] = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, s.actor.orgId),
        eq(leaveLossOfPay.ref, ref),
        eq(leaveLossOfPay.kind, 'entry'),
      ),
    );
  if (made) {
    if (made.personId !== input.personId || made.workDate !== input.date) {
      throw new ConflictError('errors.leave.badRef');
    }
    return made;
  }
  const today = await orgToday(s, options.now);
  if (input.date > today) throw new ValidationError('errors.leave.badDate');
  await assertPeriodOpen(t, { personId: input.personId, date: input.date });
  const existing = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, s.actor.orgId),
        eq(leaveLossOfPay.personId, input.personId),
        eq(leaveLossOfPay.workDate, input.date),
      ),
    );
  const net = existing.reduce(
    (sum, e) => sum + (e.kind === 'entry' ? e.milliDays : -e.milliDays),
    0,
  );
  if (net + input.milliDays > MILLI_PER_DAY) {
    throw new ConflictError('errors.leave.alreadyLossOfPay');
  }
  const seat = (await loadDirectory(t, [input.personId], input.date, input.date)).seatOf(
    input.personId,
    input.date,
  );
  const [row] = await t.tx
    .insert(leaveLossOfPay)
    .values({
      orgId: s.actor.orgId,
      personId: input.personId,
      kind: 'entry',
      source: 'penalty',
      workDate: input.date,
      milliDays: input.milliDays,
      effectiveOn: input.date,
      reason,
      ref,
      legalEntityId: seat?.legalEntityId ?? null,
      departmentId: seat?.departmentId ?? null,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'leave.loss_of_pay.entry',
    entityType: AUDIT.lossOfPay,
    entityId: row!.id,
    after: {
      personId: input.personId,
      workDate: input.date,
      milliDays: input.milliDays,
      source: 'penalty',
      ref,
    },
  });
  return row!;
}

/**
 * Reverses one entry. The reversal counts today (the organisation's date), so it lands in an open
 * period even when the original day is in a closed one. Needs `leave.lop.manage`.
 */
export async function reverseLossOfPay(
  s: ScopedSession,
  input: { entryId: string; reason: string },
  options: { now?: Date } = {},
): Promise<LossOfPayRow> {
  const reason = input.reason.trim();
  if (reason.length < 5 || reason.length > 500)
    throw new ValidationError('errors.leave.reasonLength');
  const entry = await s.get(lossOfPayResource, input.entryId);
  if (entry.kind !== 'entry') throw new ValidationError('errors.leave.notAnEntry');
  await requireVisiblePerson(s, entry.personId, p['leave.lop.manage']);
  const t = trustedSession(s);
  const [already] = await t.tx
    .select({ id: leaveLossOfPay.id })
    .from(leaveLossOfPay)
    .where(and(eq(leaveLossOfPay.orgId, s.actor.orgId), eq(leaveLossOfPay.reversesId, entry.id)));
  if (already) throw new ConflictError('errors.leave.alreadyReversed');
  const today = await orgToday(s, options.now);
  await assertPeriodOpen(t, { personId: entry.personId, date: today });
  await lockLossOfPay(t, entry.personId);
  const inserted = await insertReversal(t, entry, today, s.actor.userId, reason);
  if (!inserted) throw new ConflictError('errors.leave.alreadyReversed');
  if (entry.source !== 'unpaid_leave') {
    await restoreUnpaidLeave(t, entry, { effectiveOn: today, createdBy: s.actor.userId });
  }
  const [row] = await t.tx
    .select()
    .from(leaveLossOfPay)
    .where(and(eq(leaveLossOfPay.orgId, s.actor.orgId), eq(leaveLossOfPay.reversesId, entry.id)));
  return row!;
}

export interface LossOfPayView extends LossOfPayRow {
  personName: string;
  /** For an entry: the reversal that undid it. */
  reversedById: string | null;
}

/** The register in scope between two dates (by work date for entries, by correction date for reversals). */
export async function lossOfPayRegister(
  s: ScopedSession,
  input: { from: string; to: string; personId?: string },
): Promise<LossOfPayView[]> {
  checkRange(input.from, input.to);
  const rows = await s.list(lossOfPayResource, {
    where: and(
      gte(leaveLossOfPay.effectiveOn, input.from),
      lte(leaveLossOfPay.effectiveOn, input.to),
      input.personId ? eq(leaveLossOfPay.personId, input.personId) : undefined,
    ),
    orderBy: [desc(leaveLossOfPay.effectiveOn), desc(leaveLossOfPay.createdAt)],
    limit: 2000,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const names = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.orgId, s.actor.orgId),
        inArray(people.id, [...new Set(rows.map((r) => r.personId))]),
      ),
    );
  const reversals = await t.tx
    .select({ id: leaveLossOfPay.id, reverses: leaveLossOfPay.reversesId })
    .from(leaveLossOfPay)
    .where(
      and(
        eq(leaveLossOfPay.orgId, s.actor.orgId),
        inArray(
          leaveLossOfPay.reversesId,
          rows.filter((r) => r.kind === 'entry').map((r) => r.id),
        ),
      ),
    );
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  const reversedBy = new Map(reversals.map((r) => [r.reverses, r.id]));
  return rows.map((row) => ({
    ...row,
    personName: nameOf.get(row.personId) ?? '',
    reversedById: reversedBy.get(row.id) ?? null,
  }));
}

// ---------------------------------------------------------------------------------------------
// What period close and payroll read

export interface LossOfPayExport {
  period: { from: string; to: string };
  /** Loss-of-pay days whose work date is in the period. */
  days: {
    id: string;
    personId: string;
    workDate: string;
    milliDays: number;
    source: string;
    requestId: string | null;
  }[];
  /** Corrections made in the period: each points at the original day, which may be in an earlier period. */
  reversals: {
    id: string;
    personId: string;
    reversesId: string;
    originalWorkDate: string;
    effectiveOn: string;
    milliDays: number;
  }[];
  /**
   * Every correction of a day whose work date lies in the period, whenever it was made: before the
   * period began (unpaid leave cancelled before it started), inside it or after it. Same scope as
   * `reversals`; a correction can be in both lists. Period close nets these into the period they belong to.
   */
  reversalsOfDays: {
    id: string;
    personId: string;
    reversesId: string;
    originalWorkDate: string;
    effectiveOn: string;
    milliDays: number;
  }[];
  /** Per person: days in the period less reversals made in it. */
  totals: { personId: string; daysMilli: number; reversalsMilli: number; netMilli: number }[];
}

/**
 * Loss of pay for a period: the days dated inside it, the reversals made inside it (pointing at their
 * original day) and the net per person. A correction after close is a reversal dated in the open
 * period, so closed periods never change. Needs `leave.export.read`; people out of scope are absent.
 */
export async function lossOfPay(
  s: ScopedSession,
  input: { from: string; to: string; personIds?: readonly string[] },
): Promise<LossOfPayExport> {
  checkRange(input.from, input.to);
  const scope = await s.where(lossOfPayResource, p['leave.export.read']);
  const people_ = input.personIds?.length
    ? inArray(leaveLossOfPay.personId, [...input.personIds])
    : undefined;
  const rows = await s.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        scope,
        people_,
        gte(leaveLossOfPay.effectiveOn, input.from),
        lte(leaveLossOfPay.effectiveOn, input.to),
      ),
    )
    .orderBy(
      asc(leaveLossOfPay.personId),
      asc(leaveLossOfPay.workDate),
      asc(leaveLossOfPay.createdAt),
    );
  const days = rows
    .filter((r) => r.kind === 'entry')
    .map((r) => ({
      id: r.id,
      personId: r.personId,
      workDate: r.workDate,
      milliDays: r.milliDays,
      source: r.source,
      requestId: r.requestId,
    }));
  const reversals = rows
    .filter((r) => r.kind === 'reversal')
    .map((r) => ({
      id: r.id,
      personId: r.personId,
      reversesId: r.reversesId!,
      originalWorkDate: r.workDate,
      effectiveOn: r.effectiveOn,
      milliDays: r.milliDays,
    }));
  // Corrections of the period's own days, made at any date.
  const ofDays = await s.tx
    .select()
    .from(leaveLossOfPay)
    .where(
      and(
        scope,
        people_,
        eq(leaveLossOfPay.kind, 'reversal'),
        gte(leaveLossOfPay.workDate, input.from),
        lte(leaveLossOfPay.workDate, input.to),
      ),
    )
    .orderBy(
      asc(leaveLossOfPay.personId),
      asc(leaveLossOfPay.workDate),
      asc(leaveLossOfPay.createdAt),
    );
  const reversalsOfDays = ofDays.map((r) => ({
    id: r.id,
    personId: r.personId,
    reversesId: r.reversesId!,
    originalWorkDate: r.workDate,
    effectiveOn: r.effectiveOn,
    milliDays: r.milliDays,
  }));
  const totals = new Map<
    string,
    { personId: string; daysMilli: number; reversalsMilli: number; netMilli: number }
  >();
  const row = (personId: string) => {
    const have = totals.get(personId) ?? { personId, daysMilli: 0, reversalsMilli: 0, netMilli: 0 };
    totals.set(personId, have);
    return have;
  };
  for (const d of days) row(d.personId).daysMilli += d.milliDays;
  for (const r of reversals) row(r.personId).reversalsMilli += r.milliDays;
  for (const t of totals.values()) t.netMilli = t.daysMilli - t.reversalsMilli;
  return {
    period: { from: input.from, to: input.to },
    days,
    reversals,
    reversalsOfDays,
    totals: [...totals.values()],
  };
}

export interface LeaveTakenExport {
  period: { from: string; to: string };
  /** One row per person, leave type and day of approved leave (a half day is 500). */
  days: {
    personId: string;
    date: string;
    leaveTypeId: string;
    typeCode: string;
    paid: boolean;
    milliDays: number;
  }[];
  /** Per person and leave type. */
  totals: {
    personId: string;
    leaveTypeId: string;
    typeCode: string;
    paid: boolean;
    milliDays: number;
  }[];
}

/**
 * Approved leave taken in a period, by person, type and day, for period close and payroll. Days after
 * the end of a request cut short are not counted, nor a day off the sandwich rule added once the
 * neighbour it was counted for is gone. Needs `leave.export.read`; people out of scope are
 * absent. With `recordedUpTo`, the answer is the one the records gave at that moment.
 */
export async function leaveTaken(
  s: ScopedSession,
  input: {
    from: string;
    to: string;
    personIds?: readonly string[];
    recordedUpTo?: Date | undefined;
  },
): Promise<LeaveTakenExport> {
  checkRange(input.from, input.to);
  const scope = await s.where(requestsResource, p['leave.export.read']);
  const rows = await s.tx
    .select({ request: leaveRequests, code: leaveTypes.code, paid: leaveTypeVersions.paid })
    .from(leaveRequests)
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .innerJoin(leaveTypeVersions, eq(leaveTypeVersions.id, leaveRequests.leaveTypeVersionId))
    .where(
      and(
        scope,
        // As of a moment, leave cancelled since then was still approved.
        input.recordedUpTo
          ? inArray(leaveRequests.status, ['approved', 'cancelled'])
          : eq(leaveRequests.status, 'approved'),
        // A day off counted by the sandwich rule can lie outside the request's own dates.
        lte(leaveRequests.fromDate, addDays(input.to, SANDWICH_REACH_DAYS)),
        gte(leaveRequests.toDate, addDays(input.from, -SANDWICH_REACH_DAYS)),
        input.personIds?.length ? inArray(leaveRequests.personId, [...input.personIds]) : undefined,
      ),
    )
    .orderBy(asc(leaveRequests.personId), asc(leaveRequests.fromDate));
  const days: LeaveTakenExport['days'] = [];
  // The neighbours named by days off counted as leave, to see whether they still stand.
  const t = trustedSession(s);
  const beside = [
    ...new Set(
      rows.flatMap((r) => r.request.breakdown.flatMap((d) => (d.bridge ? [d.bridge] : []))),
    ),
  ];
  const neighbours =
    beside.length === 0
      ? []
      : await t.tx
          .select()
          .from(leaveRequests)
          .where(and(eq(leaveRequests.orgId, s.actor.orgId), inArray(leaveRequests.id, beside)));
  const all = [
    ...new Map([...neighbours, ...rows.map((r) => r.request)].map((r) => [r.id, r])).values(),
  ];
  const asOf = input.recordedUpTo ? await requestsAsRecorded(t, all, input.recordedUpTo) : all;
  const byId = new Map(asOf.map((r) => [r.id, r]));
  for (const { request: found, code, paid } of rows) {
    const request = byId.get(found.id);
    if (!request || request.status !== 'approved') continue;
    for (const d of daysStillTaken(request, (id) => byId.get(id))) {
      if (d.date < input.from || d.date > input.to) continue;
      days.push({
        personId: request.personId,
        date: d.date,
        leaveTypeId: request.leaveTypeId,
        typeCode: code,
        paid,
        milliDays: d.milliDays,
      });
    }
  }
  const totals = new Map<string, LeaveTakenExport['totals'][number]>();
  for (const d of days) {
    const key = `${d.personId}|${d.leaveTypeId}`;
    const have = totals.get(key) ?? {
      personId: d.personId,
      leaveTypeId: d.leaveTypeId,
      typeCode: d.typeCode,
      paid: d.paid,
      milliDays: 0,
    };
    have.milliDays += d.milliDays;
    totals.set(key, have);
  }
  return { period: { from: input.from, to: input.to }, days, totals: [...totals.values()] };
}
