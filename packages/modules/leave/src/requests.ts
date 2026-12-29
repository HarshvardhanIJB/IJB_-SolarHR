import { and, desc, eq, gte, inArray, lte, ne, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  documentTypes,
  documents as documentsTable,
  leaveCancellations,
  leaveLedgerEntries,
  leaveRequests,
  leaveTypeVersions,
  leaveTypes,
  people,
  type LeaveRequestDetails,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
  defineApprovalEntity,
  hasPermission,
  notify,
  submitForApproval,
  withdrawRequest,
  withdrawRequestAsSystem,
  type ScopedSession,
} from '@solarhr/core';
import { isPeriodLocked, loadDirectory, type LeaveEntry } from '@solarhr/module-attendance';
import {
  AUDIT,
  CANCELLATION_ENTITY,
  FITNESS_DOCUMENT_TYPE,
  MAX_RANGE_DAYS,
  OVERRIDABLE_PROBLEMS,
  OVERRIDE_ENTITY,
  OVERRIDE_TWO_STEP_ENTITY,
  WAITING_STATUSES,
  REQUEST_ENTITY,
  REQUEST_OWNER_TYPE,
  TWO_STEP_ENTITY,
} from './constants';
import { personCalendar } from './calendar';
import { heldEncashmentMilli } from './encashment';
import { checkTypeRules, isMaternityCase, maternityFigures, requestSpans } from './rule-checks';
import { unclosedYearEndMilli } from './year-end';
import { now as clockNow } from './clock';
import { leaveEvents } from './events';
import { holidaysOfPerson } from './holidays';
import { decorateWithApproval, ledgerLines, postLedgerEntry } from './ledger';
import { typeIneligibility, type LeaveTypeVersionRow } from './leave-types';
import { recordLeaveLossOfPay, reverseLossOfPayDays, reverseRequestLossOfPay } from './lop';
import { notifyHr } from './notify-hr';
import { leavePermissions as p } from './permissions';
import {
  orgToday,
  ownPerson,
  personFacts,
  requireVisiblePerson,
  trustedSession,
  visiblePeopleIds,
} from './person';
import { reopen } from './reopen';
import { policyBook, readLeavePolicy, type LeavePolicy } from './policy';
import {
  availableMilli,
  checkBalance,
  countLeaveDays,
  isDate,
  requestsOverlap,
  validatePortions,
  type BalanceCheck,
  type CountedDay,
  type DayCountResult,
  type Portion,
  PORTIONS,
  addDays,
  applySandwich,
  backAfter,
  bridgeStands,
  certificateDue,
  nextWorkingDay,
  type CertificateDue,
  daysBetween,
  readTypeRules,
  sandwichBridges,
} from './pure';
import { recomputeAttendance } from './recompute';
import { cancellationsResource, requestsResource } from './resources';

/*
 * Applying for leave (LVE-04). A request is for a type, a date range and a portion of the first and
 * last day. The days it counts come from one function that skips weekly offs and holidays as the
 * policy says; overlaps are refused; the balance is checked as policy says. The reporting manager
 * decides through the approval engine and the maker cannot approve. Approval debits the ledger, adds
 * loss-of-pay entries for unpaid leave and recomputes the affected attendance days. Cancelling before
 * the leave starts is the employee's own action; after it has started it needs approval.
 */

export type LeaveRequestRow = typeof leaveRequests.$inferSelect;
export type CancellationRow = typeof leaveCancellations.$inferSelect;

export interface LeaveApplication {
  leaveTypeId: string;
  fromDate: string;
  toDate: string;
  startPortion: Portion;
  endPortion: Portion;
  reason: string;
  /** The request this one extends. */
  extendsRequestId?: string | null | undefined;
  /** What the rules of the type ask for. */
  eventDate?: string | null | undefined;
  relation?: string | null | undefined;
  caseCode?: string | null | undefined;
  /** Emergency leave: when the manager was told (`YYYY-MM-DDTHH:MM`, the organisation's time), and how. */
  toldAt?: string | null | undefined;
  toldNote?: string | null | undefined;
}

type Problem = {
  code: string;
  kind: 'validation' | 'conflict';
  params?: Record<string, number | string>;
};

export interface Evaluation {
  problems: Problem[];
  count: DayCountResult | null;
  documentRequired: boolean;
  documentAfterDays: number | null;
  paid: boolean | null;
  balance: { availableMilli: number; pendingMilli: number; check: BalanceCheck } | null;
  policyVersionIds: string[];
  seat: { legalEntityId: string | null; departmentId: string | null } | null;
  typeVersion: LeaveTypeVersionRow | null;
  /** What the form has to ask because of the type's rules. */
  asks: LeaveAsks;
  stretchMilli: number | null;
  twoApprovals: boolean;
  /** The first working day after the last day asked for. */
  backOn: string | null;
}

export interface LeaveAsks {
  eventDate: boolean;
  relations: string[];
  maternityCases: boolean;
  toldManager: boolean;
  /**
   * Days allowed for the medical certificate once one is needed (0 = with the request); null where
   * the type says nothing about certificates and asks a supporting document as it always has.
   */
  medicalWithinDays: number | null;
  /** Days allowed for the fitness certificate after return; null = none is asked. */
  fitnessWithinDays: number | null;
}

const NOTHING_ASKED: LeaveAsks = {
  eventDate: false,
  relations: [],
  maternityCases: false,
  toldManager: false,
  medicalWithinDays: null,
  fitnessWithinDays: null,
};

const validation = (code: string, params?: Problem['params']): Problem => ({
  code: `errors.leave.${code}`,
  kind: 'validation',
  ...(params ? { params } : {}),
});
const conflict = (code: string, params?: Problem['params']): Problem => ({
  code: `errors.leave.${code}`,
  kind: 'conflict',
  ...(params ? { params } : {}),
});

const effectiveEnd = (r: Pick<LeaveRequestRow, 'toDate' | 'effectiveTo'>) =>
  r.effectiveTo ?? r.toDate;

/**
 * Everything a request needs checked, as a list of problems plus the count and balance, so a screen
 * can show the preview even when the request cannot be made. Reads as the system (the caller's right
 * to ask about this person was checked by the caller).
 */
export async function evaluateLeave(
  t: ScopedSession,
  personId: string,
  input: LeaveApplication,
  options: { today: string; now?: Date; excludeRequestId?: string; atApproval?: boolean },
): Promise<Evaluation> {
  const out: Evaluation = {
    problems: [],
    count: null,
    documentRequired: false,
    documentAfterDays: null,
    paid: null,
    balance: null,
    policyVersionIds: [],
    seat: null,
    typeVersion: null,
    asks: NOTHING_ASKED,
    stretchMilli: null,
    twoApprovals: false,
    backOn: null,
  };
  const { from, to } = { from: input.fromDate, to: input.toDate };
  if (!isDate(from) || !isDate(to)) {
    out.problems.push(validation('badDate'));
    return out;
  }
  if (!PORTIONS.includes(input.startPortion) || !PORTIONS.includes(input.endPortion)) {
    out.problems.push(validation('badPortions'));
    return out;
  }
  const portionProblem = validatePortions(from, to, input.startPortion, input.endPortion);
  if (portionProblem) {
    out.problems.push(validation(portionProblem));
    return out;
  }
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) {
    out.problems.push(validation('rangeTooLong'));
    return out;
  }

  const [type] = await t.tx
    .select()
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, t.actor.orgId), eq(leaveTypes.id, input.leaveTypeId)));
  if (!type || !type.active) {
    out.problems.push(validation('unknownType'));
    return out;
  }
  const [version] = await t.tx
    .select()
    .from(leaveTypeVersions)
    .where(
      and(
        eq(leaveTypeVersions.orgId, t.actor.orgId),
        eq(leaveTypeVersions.leaveTypeId, type.id),
        lte(leaveTypeVersions.effectiveFrom, from),
      ),
    )
    .orderBy(desc(leaveTypeVersions.effectiveFrom))
    .limit(1);
  if (!version || (version.effectiveTo !== null && version.effectiveTo < from)) {
    out.problems.push(validation('typeNotInForce'));
    return out;
  }
  out.typeVersion = version;
  out.paid = version.paid;
  out.documentAfterDays = version.documentAfterDays;
  let rules = readTypeRules(version.rules);

  const facts = (await personFacts(t, [personId], from)).get(personId);
  // Joined requests may lie some way either side of this one.
  const calendar = await personCalendar(t, personId, addDays(from, -90), addDays(to, 90), {
    from,
    to,
  });
  const directory = calendar.directory;
  const seat = directory.seatOf(personId, from);
  if (
    !facts ||
    !seat ||
    (facts.joinDate && facts.joinDate > from) ||
    (facts.exitDate && facts.exitDate < to)
  ) {
    out.problems.push(validation('notEmployed'));
    return out;
  }
  out.seat = { legalEntityId: seat.legalEntityId, departmentId: seat.departmentId };
  if (typeIneligibility(version, facts)) out.problems.push(validation('notEligible'));

  const book = await policyBook(t);
  const policy: LeavePolicy | null = readLeavePolicy(book, {
    gradeCode: seat.gradeCode,
    typeCode: type.code,
    date: from,
  });
  if (!policy) {
    out.problems.push(validation('noPolicy'));
    return out;
  }
  out.policyVersionIds = policy.versionIds;
  if (!policy.eligible && !out.problems.some((x) => x.code === 'errors.leave.notEligible')) {
    out.problems.push(validation('notEligible'));
  }
  if ((input.startPortion !== 'full' || input.endPortion !== 'full') && !version.halfDaysAllowed) {
    out.problems.push(validation('halfDaysNotAllowed'));
  }
  if (!options.atApproval && from < addDays(options.today, -policy.backdateDays)) {
    out.problems.push(validation('tooLate', { days: policy.backdateDays }));
  }

  // Maternity: the statutory pack gives the length and the notice of the case picked.
  if (rules.statutory === 'maternity') {
    const figures = await maternityFigures(t, from);
    const which = input.caseCode ?? '';
    if (!figures) out.problems.push(validation('noStatutoryFigures'));
    else if (!isMaternityCase(which)) out.problems.push(validation('caseMissing'));
    else {
      out.policyVersionIds = [...out.policyVersionIds, figures.versionId];
      rules = {
        ...rules,
        daysPerOccasion: figures.days[which],
        dayUnit: 'calendar',
        ...(which === 'miscarriage'
          ? {}
          : { notice: [{ moreThanDays: 0, amount: figures.noticeDays, unit: 'days' as const }] }),
      };
    }
  }
  out.asks = {
    eventDate: rules.eventWithinDays !== undefined || rules.daysPerOccasion !== undefined,
    relations: rules.relations ?? [],
    maternityCases: rules.statutory === 'maternity',
    toldManager: rules.emergency !== undefined,
    medicalWithinDays:
      rules.medicalWithinDays ?? (rules.fitnessWithinDays === undefined ? null : 0),
    fitnessWithinDays: rules.fitnessWithinDays ?? null,
  };
  out.twoApprovals = rules.twoApprovals ?? false;

  // Count the days: weekly offs from the roster, holidays from the published calendars at the place of work.
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (!directory.seatOf(personId, d)) {
      out.problems.push(validation('notEmployed'));
      return out;
    }
  }
  if (type.category === 'optional_holiday') {
    const optional = (
      await holidaysOfPerson(t, { personId, year: Number(from.slice(0, 4)) })
    ).filter((h) => h.kind === 'optional');
    if (from !== to || !optional.some((h) => h.date === from)) {
      out.problems.push(validation('notOptionalHoliday'));
    }
  }
  const spans = await requestSpans(t, personId, options.excludeRequestId);
  const subjectOf = (milliDays: number) => ({
    id: 'new',
    typeCode: type.code,
    fromDate: from,
    toDate: to,
    startPortion: input.startPortion,
    endPortion: input.endPortion,
    milliDays,
  });
  const sandwich = (days: readonly CountedDay[]): readonly CountedDay[] => {
    const total = days.reduce((sum, d) => sum + d.milliDays, 0);
    if (total === 0) return days;
    const bridges = sandwichBridges(
      subjectOf(total),
      spans.filter((x) => x.typeCode === type.code),
      calendar.isOff,
    );
    return applySandwich(
      days,
      bridges.map((b) => ({ ...b, label: calendar.holidayOn(b.date) })),
    );
  };
  // An entitlement in calendar days counts every day; in working days it never counts a day off.
  const unit = rules.dayUnit;
  let count: DayCountResult;
  try {
    count = countLeaveDays({
      from,
      to,
      startPortion: input.startPortion,
      endPortion: input.endPortion,
      isWeeklyOff: calendar.isWeeklyOff,
      holidayOn: calendar.holidayOn,
      rules: {
        skipWeeklyOffs: unit ? unit === 'working' : policy.skipWeeklyOffs,
        skipHolidays: unit ? unit === 'working' : policy.skipHolidays,
        ...(rules.sandwich ? { adjust: sandwich } : {}),
      },
    });
  } catch {
    out.problems.push(validation('badPortions'));
    return out;
  }
  out.count = count;
  if (count.totalMilli === 0) out.problems.push(validation('nothingToCount'));
  if (policy.maxConsecutiveMilli > 0 && count.totalMilli > policy.maxConsecutiveMilli) {
    out.problems.push(validation('tooLong', { days: policy.maxConsecutiveMilli / 1000 }));
  }

  const checked = await checkTypeRules(t, {
    personId,
    facts,
    typeCode: type.code,
    gradeCode: seat.gradeCode,
    rules,
    maxConsecutiveMilli: policy.maxConsecutiveMilli,
    subject: subjectOf(count.totalMilli),
    spans,
    calendar,
    today: options.today,
    now: options.now ?? clockNow(),
    details: {
      eventDate: input.eventDate ?? undefined,
      relation: input.relation ?? undefined,
      toldAt: input.toldAt ?? undefined,
    },
    atApproval: options.atApproval ?? false,
  });
  out.stretchMilli = checked.stretchMilli;
  out.backOn = nextWorkingDay(to, calendar.isOff);
  for (const x of checked.problems) out.problems.push(validation(x.code, x.params));
  const documentDays = rules.certificateAcrossRequests ? checked.stretchMilli : count.totalMilli;
  if (version.documentAfterDays !== null && documentDays > version.documentAfterDays * 1000) {
    out.documentRequired = true;
  }

  // Overlap with the person's other requests that are waiting, sent back or approved.
  const others = await t.tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, personId),
        inArray(leaveRequests.status, [...WAITING_STATUSES, 'approved']),
        lte(leaveRequests.fromDate, to),
        gte(leaveRequests.toDate, from),
        options.excludeRequestId ? ne(leaveRequests.id, options.excludeRequestId) : undefined,
      ),
    );
  for (const other of others) {
    const cut = other.effectiveTo !== null;
    if (
      requestsOverlap(
        {
          fromDate: from,
          toDate: to,
          startPortion: input.startPortion,
          endPortion: input.endPortion,
        },
        {
          fromDate: other.fromDate,
          toDate: effectiveEnd(other),
          startPortion: other.startPortion as Portion,
          endPortion: cut ? 'full' : (other.endPortion as Portion),
        },
      )
    ) {
      out.problems.push(conflict('overlap'));
      break;
    }
  }

  // Balance, as the policy says.
  const lines = (await ledgerLines(t, personId, type.id)).map((x) => x.line);
  const pending = await t.tx
    .select({ milli: sql<number>`coalesce(sum(${leaveRequests.milliDays}), 0)::int` })
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, personId),
        eq(leaveRequests.leaveTypeId, type.id),
        inArray(leaveRequests.status, [...WAITING_STATUSES]),
        options.excludeRequestId ? ne(leaveRequests.id, options.excludeRequestId) : undefined,
      ),
    );
  // What the year end will take from the balance is not offered to a request of the new year.
  const available =
    availableMilli(lines, from) -
    (await unclosedYearEndMilli(t, {
      personId,
      leaveTypeId: type.id,
      capMilli: policy.capMilli,
      from,
    }));
  const waiting = (pending[0]?.milli ?? 0) + (await heldEncashmentMilli(t, personId, type.id));
  const check = checkBalance({
    // Rotation blocks are earned: they are never taken beyond what was earned.
    mode: policy.balanceCheck || type.category === 'rotation' ? 'block' : 'none',
    availableMilli: available,
    pendingMilli: waiting,
    requestedMilli: count.totalMilli,
  });
  out.balance = { availableMilli: available, pendingMilli: waiting, check };
  if (!check.ok) out.problems.push(conflict('insufficient', { shortMilli: check.shortMilli }));

  // A closed period is never changed.
  for (const day of count.days) {
    if (day.milliDays > 0 && (await isPeriodLocked(t, { personId, date: day.date }))) {
      out.problems.push(conflict('periodClosed'));
      break;
    }
  }
  return out;
}

function throwFirst(problems: Problem[]): never {
  const first = problems[0]!;
  const error = first.kind === 'conflict' ? ConflictError : ValidationError;
  // The screens read the figures of a refusal from the preview; services and tests from here.
  throw Object.assign(new error(first.code), { params: first.params ?? {} });
}

export interface LeavePreview {
  ok: boolean;
  problems: { code: string; params: Record<string, number | string> }[];
  days: CountedDay[];
  totalMilli: number;
  spanDays: number;
  documentRequired: boolean;
  availableMilli: number | null;
  pendingMilli: number | null;
  asks: LeaveAsks;
  /** HR may file the request although these problems refuse it. */
  overridable: boolean;
}

/** What a request would count and whether it can be made, for the form, without saving anything. Needs `leave.request.create`. */
export async function previewLeave(
  s: ScopedSession,
  input: LeaveApplication,
  options: { now?: Date } = {},
): Promise<LeavePreview> {
  if (!hasPermission(s.actor, p['leave.request.create'])) throw new AccessDeniedError();
  const { personId } = await ownPerson(s);
  const t = trustedSession(s);
  const result = await evaluateLeave(t, personId, input, {
    today: await orgToday(s, options.now),
    ...(options.now ? { now: options.now } : {}),
  });
  return previewOf(result);
}

function previewOf(result: Evaluation): LeavePreview {
  return {
    ok: result.problems.length === 0,
    problems: result.problems.map((x) => ({ code: x.code, params: x.params ?? {} })),
    days: result.count?.days ?? [],
    totalMilli: result.count?.totalMilli ?? 0,
    spanDays: result.count?.spanDays ?? 0,
    documentRequired: result.documentRequired,
    availableMilli: result.balance?.availableMilli ?? null,
    pendingMilli: result.balance?.pendingMilli ?? null,
    asks: result.asks,
    overridable: result.problems.length > 0 && result.problems.every((x) => overridable(x.code)),
  };
}

const overridable = (code: string): boolean =>
  (OVERRIDABLE_PROBLEMS as readonly string[]).includes(code.replace('errors.leave.', ''));

const REASON_MIN = 3;
const REASON_MAX = 500;

/** One request at a time per person, so two applications cannot both pass the overlap check. */
async function lockPerson(s: ScopedSession, personId: string): Promise<void> {
  await s.tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${'leave:' + personId}, 0))`,
  );
}

/** Applies for leave as the signed-in person; the reporting manager decides. Needs `leave.request.create`. */
export async function applyForLeave(
  s: ScopedSession,
  input: LeaveApplication,
  options: { now?: Date } = {},
): Promise<LeaveRequestRow> {
  if (!hasPermission(s.actor, p['leave.request.create'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new ValidationError('errors.leave.reasonLength');
  }
  await lockPerson(s, personId);
  const t = trustedSession(s);
  const today = await orgToday(s, at);
  if (input.extendsRequestId) {
    const [original] = await t.tx
      .select()
      .from(leaveRequests)
      .where(
        and(eq(leaveRequests.orgId, s.actor.orgId), eq(leaveRequests.id, input.extendsRequestId)),
      );
    if (
      !original ||
      original.personId !== personId ||
      original.leaveTypeId !== input.leaveTypeId ||
      !['pending', 'approved'].includes(original.status)
    ) {
      throw new ValidationError('errors.leave.cannotExtend');
    }
  }
  const result = await evaluateLeave(t, personId, input, { today, now: at });
  if (result.problems.length > 0) throwFirst(result.problems);
  return fileRequest(s, {
    personId,
    input,
    reason,
    result,
    entityType: result.twoApprovals ? TWO_STEP_ENTITY : REQUEST_ENTITY,
    title: `Leave, ${input.fromDate} to ${input.toDate}`,
    now: at,
  });
}

const detailsOf = (input: LeaveApplication): LeaveRequestDetails => ({
  ...(input.eventDate ? { eventDate: input.eventDate } : {}),
  ...(input.relation ? { relation: input.relation } : {}),
  ...(input.caseCode ? { caseCode: input.caseCode } : {}),
  ...(input.toldAt ? { toldAt: input.toldAt } : {}),
  ...(input.toldNote ? { toldNote: input.toldNote.slice(0, 200) } : {}),
});

async function fileRequest(
  s: ScopedSession,
  filing: {
    personId: string;
    input: LeaveApplication;
    reason: string;
    result: Evaluation;
    entityType: string;
    title: string;
    now: Date;
    override?: LeaveRequestDetails['override'];
  },
): Promise<LeaveRequestRow> {
  const { personId, input, result } = filing;
  const count = result.count!;
  const row = await s.create(requestsResource, {
    personId,
    leaveTypeId: input.leaveTypeId,
    leaveTypeVersionId: result.typeVersion!.id,
    fromDate: input.fromDate,
    toDate: input.toDate,
    startPortion: input.startPortion,
    endPortion: input.endPortion,
    milliDays: count.totalMilli,
    breakdown: count.days.map((d) => ({
      date: d.date,
      portion: d.portion,
      milliDays: d.milliDays,
      skipped: d.skipped,
      label: d.label,
      ...(d.sandwiched ? { sandwiched: d.sandwiched } : {}),
      ...(d.bridge ? { bridge: d.bridge } : {}),
    })),
    details: {
      ...detailsOf(input),
      askedOn: await orgToday(s, filing.now),
      ...(result.backOn ? { backOn: result.backOn } : {}),
      ...(result.documentRequired && result.asks.medicalWithinDays !== null
        ? { medicalWithinDays: result.asks.medicalWithinDays }
        : {}),
      ...(result.documentRequired && result.asks.fitnessWithinDays !== null
        ? { fitnessWithinDays: result.asks.fitnessWithinDays }
        : {}),
      ...(filing.override ? { override: filing.override } : {}),
    },
    reason: filing.reason,
    status: 'pending',
    extendsRequestId: input.extendsRequestId ?? null,
    documentRequired: result.documentRequired,
    policyVersionIds: result.policyVersionIds,
    legalEntityId: result.seat!.legalEntityId,
    departmentId: result.seat!.departmentId,
  });
  await submitForApproval(
    s,
    {
      entityType: filing.entityType,
      entityId: row.id,
      makerId: s.actor.userId!,
      title: filing.title,
      facts: {
        subjectId: personId,
        ...(result.seat!.legalEntityId ? { legalEntityId: result.seat!.legalEntityId } : {}),
        ...(result.seat!.departmentId ? { departmentId: result.seat!.departmentId } : {}),
        days: count.totalMilli / 1000,
      },
    },
    { now: filing.now },
  );
  return row;
}

/** The signed-in person, if the login is a person's: nobody sets the rules aside for themself. */
async function ownPersonId(s: ScopedSession): Promise<string | null> {
  if (!s.actor.userId) return null;
  const [row] = await trustedSession(s)
    .tx.select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)));
  return row?.id ?? null;
}

/** What a request for another person would count and which rules refuse it. Needs `leave.request.override`. */
export async function previewOverride(
  s: ScopedSession,
  input: LeaveApplication & { personId: string },
  options: { now?: Date } = {},
): Promise<LeavePreview> {
  if (!hasPermission(s.actor, p['leave.request.override'])) throw new AccessDeniedError();
  await requireVisiblePerson(s, input.personId, p['leave.request.read']);
  if (input.personId === (await ownPersonId(s))) {
    throw new ValidationError('errors.leave.ownOverride');
  }
  const at = options.now ?? clockNow();
  const result = await evaluateLeave(trustedSession(s), input.personId, input, {
    today: await orgToday(s, at),
    now: at,
  });
  return previewOf(result);
}

/** The people and types HR may file an exception for. Needs `leave.request.override`. */
export async function overrideOptions(
  s: ScopedSession,
): Promise<{ people: { id: string; name: string }[]; types: { id: string; name: string }[] }> {
  if (!hasPermission(s.actor, p['leave.request.override'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const staff = await t.tx
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.active, true)))
    .orderBy(people.fullName);
  const visible = new Set(
    await visiblePeopleIds(
      s,
      staff.map((x) => x.id),
      p['leave.request.read'],
    ),
  );
  const types = await t.tx
    .select({ id: leaveTypes.id, name: leaveTypes.name })
    .from(leaveTypes)
    .where(and(eq(leaveTypes.orgId, s.actor.orgId), eq(leaveTypes.active, true)))
    .orderBy(leaveTypes.sortOrder);
  const own = await ownPersonId(s);
  return { people: staff.filter((x) => visible.has(x.id) && x.id !== own), types };
}

/**
 * HR files leave for a person although a rule refuses it, saying why. The rules set aside are kept on
 * the request, which goes the way it would have gone and then to a second HR approver. Never one's
 * own. Needs `leave.request.override`.
 */
export async function overrideLeave(
  s: ScopedSession,
  input: LeaveApplication & { personId: string; overrideReason: string },
  options: { now?: Date } = {},
): Promise<LeaveRequestRow> {
  if (!hasPermission(s.actor, p['leave.request.override'])) throw new AccessDeniedError();
  const at = options.now ?? clockNow();
  const reason = input.reason.trim();
  const why = input.overrideReason.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX) {
    throw new ValidationError('errors.leave.reasonLength');
  }
  if (why.length < 10 || why.length > REASON_MAX) {
    throw new ValidationError('errors.leave.overrideReason');
  }
  await requireVisiblePerson(s, input.personId, p['leave.request.read']);
  if (input.personId === (await ownPersonId(s))) {
    throw new ValidationError('errors.leave.ownOverride');
  }
  await lockPerson(s, input.personId);
  const t = trustedSession(s);
  const today = await orgToday(s, at);
  const result = await evaluateLeave(t, input.personId, input, { today, now: at });
  if (result.problems.length === 0) throw new ValidationError('errors.leave.nothingToOverride');
  const fixed = result.problems.filter((x) => !overridable(x.code));
  if (fixed.length > 0) throwFirst(fixed);
  const row = await fileRequest(s, {
    personId: input.personId,
    input,
    reason,
    result,
    entityType: result.twoApprovals ? OVERRIDE_TWO_STEP_ENTITY : OVERRIDE_ENTITY,
    title: `Leave outside the rules, ${input.fromDate} to ${input.toDate}`,
    now: at,
    override: {
      reason: why,
      problems: result.problems.map((x) => ({ code: x.code, params: x.params ?? {} })),
    },
  });
  await s.audit({
    action: 'leave.request.override',
    entityType: AUDIT.request,
    entityId: row.id,
    after: { rules: result.problems.map((x) => x.code) },
    metadata: { personId: input.personId },
  });
  return row;
}

/*
 * Withdraws a request that somebody other than its maker may let go, as the system. The person the
 * leave is for may withdraw what was filed for them, waiting or sent back: it is their leave. HR may
 * withdraw what was sent back, which holds its days until it is sent again or withdrawn, and no
 * screen need ever do either. Nothing expires by itself.
 */
async function closeForAnother(
  s: ScopedSession,
  row: LeaveRequestRow,
  input: { by: 'person' | 'hr'; comment: string | null; now: Date },
): Promise<void> {
  const approvalId = await approvalOf(s, REQUEST_ENTITIES, row.id);
  if (!approvalId) throw new ConflictError('errors.leave.notCancellable');
  await withdrawRequestAsSystem(
    trustedSession(s),
    approvalId,
    {
      comment: input.comment ?? 'Withdrawn after it was sent back.',
      causedBy: { entityType: AUDIT.request, entityId: row.id },
      ...(input.by === 'hr' ? { closedBy: 'hr' as const } : {}),
    },
    { now: input.now },
  );
  await s.audit({
    action: 'leave.request.cancel',
    entityType: AUDIT.request,
    entityId: row.id,
    after: { status: 'withdrawn', by: input.by },
    metadata: { personId: row.personId },
  });
}

/**
 * HR withdraws a request that was sent back and left there. Needs `leave.request.override` over the
 * person.
 */
export async function withdrawSentBackLeave(
  s: ScopedSession,
  input: { requestId: string },
  options: { now?: Date } = {},
): Promise<void> {
  if (!hasPermission(s.actor, p['leave.request.override'])) throw new AccessDeniedError();
  const t = trustedSession(s);
  const [found] = await t.tx
    .select({ personId: leaveRequests.personId })
    .from(leaveRequests)
    .where(and(eq(leaveRequests.orgId, s.actor.orgId), eq(leaveRequests.id, input.requestId)));
  if (!found) throw new NotFoundError();
  await requireVisiblePerson(s, found.personId, p['leave.request.override']);
  await lockPerson(s, found.personId);
  const row = await lockRequest(t, input.requestId);
  if (row.status !== 'sent_back') throw new ConflictError('errors.leave.notSentBack');
  await closeForAnother(s, row, {
    by: 'hr',
    comment: 'Withdrawn by HR after it was sent back.',
    now: options.now ?? clockNow(),
  });
  await notifyPerson(t, row.personId, 'withdrawn', row.fromDate, row.toDate);
}

/** Extends leave: a linked new request that starts where the earlier one ends. Needs `leave.request.create`. */
export async function extendLeave(
  s: ScopedSession,
  input: { requestId: string; toDate: string; endPortion?: Portion | undefined; reason: string },
  options: { now?: Date } = {},
): Promise<LeaveRequestRow> {
  const original = await s.get(requestsResource, input.requestId);
  const { personId } = await ownPerson(s);
  if (original.personId !== personId) throw new NotFoundError();
  const endsInFirstHalf = original.endPortion === 'first_half' && original.effectiveTo === null;
  const fromDate = endsInFirstHalf ? original.toDate : addDays(effectiveEnd(original), 1);
  return applyForLeave(
    s,
    {
      leaveTypeId: original.leaveTypeId,
      fromDate,
      toDate: input.toDate,
      startPortion: endsInFirstHalf ? 'second_half' : 'full',
      endPortion: input.endPortion ?? 'full',
      reason: input.reason,
      extendsRequestId: original.id,
    },
    options,
  );
}

// ---------------------------------------------------------------------------------------------
// Cancelling

const REQUEST_ENTITIES = [
  REQUEST_ENTITY,
  TWO_STEP_ENTITY,
  OVERRIDE_ENTITY,
  OVERRIDE_TWO_STEP_ENTITY,
];

async function approvalOf(
  s: ScopedSession,
  entityTypes: readonly string[],
  entityId: string,
): Promise<string | null> {
  const [row] = await trustedSession(s)
    .tx.select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        inArray(approvalRequests.entityType, [...entityTypes]),
        eq(approvalRequests.entityId, entityId),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Releases the days of a request from a date on: gives them back to the balance, reverses loss of pay
 * and recomputes attendance. Used for a cancellation before the start and for ending leave early.
 */
async function releaseDays(
  t: ScopedSession,
  request: LeaveRequestRow,
  input: { fromDate: string; key: string; today: string; actorUserId: string | null; now?: Date },
): Promise<number> {
  // Days the sandwich rule added around the request go with it.
  const whole = input.fromDate <= request.fromDate;
  // Days counted because of a neighbour that no longer encloses them were given back then.
  const partners = await bridgePartners(t, request.breakdown);
  const released = request.breakdown
    .filter(
      (d) =>
        (whole || d.date >= input.fromDate) &&
        (d.date <= effectiveEnd(request) || (!!d.bridge && request.effectiveTo === null)) &&
        (!d.bridge || bridgeStands(d.date, partners.get(d.bridge))),
    )
    .reduce((sum, d) => sum + d.milliDays, 0);
  if (released > 0) {
    const [debit] = await t.tx
      .select()
      .from(leaveLedgerEntries)
      .where(
        and(
          eq(leaveLedgerEntries.orgId, t.actor.orgId),
          eq(leaveLedgerEntries.sourceType, 'request'),
          eq(leaveLedgerEntries.sourceId, request.id),
          eq(leaveLedgerEntries.kind, 'debit'),
        ),
      );
    if (debit) {
      await postLedgerEntry(t, {
        personId: request.personId,
        leaveTypeId: request.leaveTypeId,
        kind: 'adjustment',
        milliDays: released,
        effectiveOn: input.today,
        sourceType: 'request_release',
        sourceId: request.id,
        idempotencyKey: input.key,
        explanation: [
          {
            code: 'request.release',
            params: { from: input.fromDate, to: effectiveEnd(request), milliDays: released },
            versionIds: [],
          },
        ],
        legalEntityId: request.legalEntityId,
        departmentId: request.departmentId,
        createdBy: input.actorUserId,
      });
    }
    await reverseRequestLossOfPay(t, {
      requestId: request.id,
      fromDate: whole ? (request.breakdown[0]?.date ?? input.fromDate) : input.fromDate,
      effectiveOn: input.today,
      createdBy: input.actorUserId,
      reason: 'Leave cancelled',
    });
  }
  await recomputeAttendance(t, {
    personIds: [request.personId],
    from: input.fromDate,
    to: effectiveEnd(request),
    ...(input.now ? { now: input.now } : {}),
  });
  return released;
}

/** The neighbours named by a request's bridge days, as they stand now. */
async function bridgePartners(
  t: ScopedSession,
  breakdown: LeaveRequestRow['breakdown'],
): Promise<Map<string, LeaveRequestRow>> {
  const ids = [...new Set(breakdown.flatMap((d) => (d.bridge ? [d.bridge] : [])))];
  if (ids.length === 0) return new Map();
  const rows = await t.tx
    .select()
    .from(leaveRequests)
    .where(and(eq(leaveRequests.orgId, t.actor.orgId), inArray(leaveRequests.id, ids)));
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * A request that no longer stands (withdrawn, refused, cancelled or cut short) no longer encloses
 * the days off beside it: a neighbour that counted them because of it gets them back.
 */
async function releaseBridges(
  t: ScopedSession,
  gone: Pick<LeaveRequestRow, 'id' | 'personId'>,
  input: { today: string; actorUserId: string | null },
): Promise<void> {
  const neighbours = await t.tx
    .select()
    .from(leaveRequests)
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, gone.personId),
        eq(leaveRequests.status, 'approved'),
      ),
    );
  const [now] = await t.tx
    .select()
    .from(leaveRequests)
    .where(and(eq(leaveRequests.orgId, t.actor.orgId), eq(leaveRequests.id, gone.id)));
  for (const other of neighbours) {
    const days = other.breakdown.filter(
      (d) => d.bridge === gone.id && d.milliDays > 0 && !bridgeStands(d.date, now),
    );
    if (days.length === 0) continue;
    const milli = days.reduce((sum, d) => sum + d.milliDays, 0);
    const [debit] = await t.tx
      .select({ id: leaveLedgerEntries.id })
      .from(leaveLedgerEntries)
      .where(
        and(
          eq(leaveLedgerEntries.orgId, t.actor.orgId),
          eq(leaveLedgerEntries.sourceType, 'request'),
          eq(leaveLedgerEntries.sourceId, other.id),
        ),
      );
    if (debit) {
      await postLedgerEntry(t, {
        personId: other.personId,
        leaveTypeId: other.leaveTypeId,
        kind: 'adjustment',
        milliDays: milli,
        effectiveOn: input.today,
        sourceType: 'request_release',
        sourceId: other.id,
        idempotencyKey: `unbridge:${other.id}:${gone.id}:${days[0]!.date}`,
        explanation: [
          {
            code: 'request.release',
            params: { from: days[0]!.date, to: days[days.length - 1]!.date, milliDays: milli },
            versionIds: [],
          },
        ],
        legalEntityId: other.legalEntityId,
        departmentId: other.departmentId,
        createdBy: input.actorUserId,
      });
    }
    await reverseLossOfPayDays(t, {
      requestId: other.id,
      dates: days.map((d) => d.date),
      effectiveOn: input.today,
      createdBy: input.actorUserId,
      reason: 'The leave beside these days off was cancelled',
    });
  }
}

/**
 * Cancels the signed-in person's leave. A request still waiting is withdrawn; approved leave that has
 * not started is cancelled at once (their own action, audited); leave that has started needs
 * `requestEarlyEnd`, which a manager approves.
 */
export async function cancelLeave(
  s: ScopedSession,
  input: { requestId: string; reason?: string | undefined },
  options: { now?: Date } = {},
): Promise<LeaveRequestRow> {
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  const row = await s.get(requestsResource, input.requestId);
  if (row.personId !== personId) throw new NotFoundError();
  await lockPerson(s, personId);
  const today = await orgToday(s, at);
  const t = trustedSession(s);
  if (row.status === 'pending' || row.status === 'sent_back') {
    const approvalId = await approvalOf(s, REQUEST_ENTITIES, row.id);
    if (!approvalId) throw new ConflictError('errors.leave.notCancellable');
    const [filed] = await t.tx
      .select({ maker: approvalRequests.makerId, sender: approvalRequests.submittedBy })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, approvalId));
    // Filed for them by somebody else: still their leave, and theirs to withdraw. HR is told.
    if (![filed?.maker, filed?.sender].includes(s.actor.userId!)) {
      await closeForAnother(s, row, {
        by: 'person',
        comment: input.reason ?? 'Withdrawn by the person the leave is for.',
        now: at,
      });
      const [person] = await t.tx
        .select({ name: people.fullName })
        .from(people)
        .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
      await notifyHr(t, {
        event: leaveEvents.withdrawnByPerson,
        vars: { name: person!.name, from: row.fromDate, to: row.toDate },
        path: '/staff/leave/requests',
        today,
      });
      return s.get(requestsResource, row.id);
    }
    await withdrawRequest(s, approvalId, { comment: input.reason ?? null }, { now: at });
    await s.audit({
      action: 'leave.request.cancel',
      entityType: AUDIT.request,
      entityId: row.id,
      after: { status: 'withdrawn' },
    });
    return s.get(requestsResource, row.id);
  }
  if (row.status !== 'approved') throw new ConflictError('errors.leave.notCancellable');
  if (today >= row.fromDate) throw new ConflictError('errors.leave.startedNeedsApproval');
  await assertOpenDays(t, row, row.fromDate);
  const updated = await s.update(requestsResource, row.id, { status: 'cancelled' });
  await releaseDays(t, row, {
    fromDate: row.fromDate,
    key: `release:${row.id}`,
    today,
    actorUserId: s.actor.userId,
    now: at,
  });
  await releaseBridges(t, row, { today, actorUserId: s.actor.userId });
  await s.audit({
    action: 'leave.request.cancel',
    entityType: AUDIT.request,
    entityId: row.id,
    after: { status: 'cancelled', by: 'employee' },
    metadata: { personId },
  });
  return updated;
}

async function assertOpenDays(t: ScopedSession, row: LeaveRequestRow, from: string): Promise<void> {
  for (const d of row.breakdown) {
    if (
      d.milliDays > 0 &&
      d.date >= from &&
      (await isPeriodLocked(t, { personId: row.personId, date: d.date }))
    ) {
      throw new ConflictError('errors.leave.periodClosed');
    }
  }
}

/** Asks for leave that has started to end early: days from `cancelFrom` are released once a manager approves. */
export async function requestEarlyEnd(
  s: ScopedSession,
  input: { requestId: string; cancelFrom: string; reason: string },
  options: { now?: Date } = {},
): Promise<CancellationRow> {
  const at = options.now ?? clockNow();
  const { personId } = await ownPerson(s);
  await lockPerson(s, personId);
  const row = await s.get(requestsResource, input.requestId);
  if (row.personId !== personId) throw new NotFoundError();
  const today = await orgToday(s, at);
  const reason = input.reason.trim();
  if (reason.length < REASON_MIN || reason.length > REASON_MAX)
    throw new ValidationError('errors.leave.reasonLength');
  await assertCanEndEarly(trustedSession(s), row, { cancelFrom: input.cancelFrom, today });
  const cancellation = await s.create(cancellationsResource, {
    requestId: row.id,
    personId,
    cancelFrom: input.cancelFrom,
    reason,
    status: 'pending',
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
  });
  await submitForApproval(
    s,
    {
      entityType: CANCELLATION_ENTITY,
      entityId: cancellation.id,
      makerId: s.actor.userId!,
      title: `End leave early, ${input.cancelFrom}`,
      facts: {
        subjectId: personId,
        ...(row.legalEntityId ? { legalEntityId: row.legalEntityId } : {}),
        ...(row.departmentId ? { departmentId: row.departmentId } : {}),
      },
    },
    { now: at },
  );
  return cancellation;
}

// ---------------------------------------------------------------------------------------------
// Reading requests

export interface LeaveRequestView extends LeaveRequestRow {
  personName: string;
  typeName: string;
  typeCode: string;
  typeCategory: string;
  paid: boolean;
  approvalRequestId: string | null;
  /** Where the leave is relative to the organisation's date: not started, under way, or over. */
  phase: 'upcoming' | 'started' | 'past';
  /** An approved request with an early end waiting for a decision. */
  pendingCancellation: { id: string; cancelFrom: string; approvalRequestId: string | null } | null;
  documentCount: number;
  /** The medical certificate still owed on a request waiting for it. */
  medicalDue: CertificateDue | null;
  /** The fitness certificate owed since the person came back; it holds nothing. */
  fitnessDue: CertificateDue | null;
}

/** Which of the requests have a medical paper, and which a fitness one. */
async function papersOf(
  t: ScopedSession,
  requestIds: readonly string[],
): Promise<{ medical: Set<string>; fitness: Set<string> }> {
  const out = { medical: new Set<string>(), fitness: new Set<string>() };
  if (requestIds.length === 0) return out;
  const rows = await t.tx
    .select({ ownerId: documentsTable.ownerEntityId, key: documentTypes.key })
    .from(documentsTable)
    .innerJoin(documentTypes, eq(documentTypes.id, documentsTable.documentTypeId))
    .where(
      and(
        eq(documentsTable.orgId, t.actor.orgId),
        eq(documentsTable.ownerEntityType, REQUEST_OWNER_TYPE),
        eq(documentsTable.status, 'active'),
        inArray(documentsTable.ownerEntityId, [...requestIds]),
      ),
    );
  for (const row of rows) {
    (row.key === FITNESS_DOCUMENT_TYPE ? out.fitness : out.medical).add(row.ownerId);
  }
  return out;
}

/**
 * The certificates still owed. A medical one is owed on a request that waits for it, from the day it
 * was asked; a fitness one on approved leave, from the day the person is back (after any extension),
 * until it is filed on any request of that absence. Reads nothing when no request asks for either.
 */
async function certificatesOwed(
  t: ScopedSession,
  rows: readonly LeaveRequestRow[],
  today: string,
): Promise<{ medical: Map<string, CertificateDue>; fitness: Map<string, CertificateDue> }> {
  const out = {
    medical: new Map<string, CertificateDue>(),
    fitness: new Map<string, CertificateDue>(),
  };
  const waiting = rows.filter(
    (r) =>
      r.documentRequired &&
      r.details.medicalWithinDays !== undefined &&
      (r.status === 'pending' || r.status === 'sent_back'),
  );
  const returned = rows.filter(
    (r) =>
      r.documentRequired && r.status === 'approved' && r.details.fitnessWithinDays !== undefined,
  );
  if (waiting.length === 0 && returned.length === 0) return out;
  const later =
    returned.length === 0
      ? []
      : await t.tx
          .select()
          .from(leaveRequests)
          .where(
            and(
              eq(leaveRequests.orgId, t.actor.orgId),
              eq(leaveRequests.status, 'approved'),
              inArray(leaveRequests.personId, [...new Set(returned.map((r) => r.personId))]),
            ),
          );
  const away = (r: LeaveRequestRow) => ({
    id: r.id,
    personId: r.personId,
    leaveTypeId: r.leaveTypeId,
    fromDate: r.fromDate,
    toDate: effectiveEnd(r),
    // Cut short, they are back the day after; else the working day worked out when they asked.
    backOn: r.effectiveTo ? addDays(r.effectiveTo, 1) : (r.details.backOn ?? addDays(r.toDate, 1)),
  });
  const absences = returned.map((r) => ({
    row: r,
    ...backAfter(
      away(r),
      later
        .filter(
          (x) => x.personId === r.personId && x.leaveTypeId === r.leaveTypeId && x.id !== r.id,
        )
        .map(away),
    ),
  }));
  const papers = await papersOf(t, [
    ...waiting.map((r) => r.id),
    ...absences.flatMap((a) => a.chain.map((x) => x.id)),
  ]);
  for (const r of waiting) {
    if (papers.medical.has(r.id)) continue;
    const due = certificateDue(
      r.details.askedOn ?? r.fromDate,
      r.details.medicalWithinDays!,
      today,
    );
    if (due) out.medical.set(r.id, due);
  }
  for (const absence of absences) {
    if (absence.chain.some((x) => papers.fitness.has(x.id))) continue;
    const due = certificateDue(absence.backOn, absence.row.details.fitnessWithinDays!, today);
    if (due) out.fitness.set(absence.row.id, due);
  }
  return out;
}

export async function listLeaveRequests(
  s: ScopedSession,
  filter: {
    status?: LeaveRequestRow['status'][];
    from?: string;
    to?: string;
    personId?: string;
  } = {},
): Promise<LeaveRequestView[]> {
  const rows = await s.list(requestsResource, {
    where: and(
      filter.status ? inArray(leaveRequests.status, filter.status) : undefined,
      filter.from ? gte(leaveRequests.toDate, filter.from) : undefined,
      filter.to ? lte(leaveRequests.fromDate, filter.to) : undefined,
      filter.personId ? eq(leaveRequests.personId, filter.personId) : undefined,
    ),
    orderBy: [desc(leaveRequests.fromDate), desc(leaveRequests.createdAt)],
    limit: 1000,
  });
  if (rows.length === 0) return [];
  const t = trustedSession(s);
  const decorated = await decorateWithApproval(s, rows, REQUEST_ENTITIES);
  const codes = await t.tx
    .select({ id: leaveTypes.id, code: leaveTypes.code, category: leaveTypes.category })
    .from(leaveTypes)
    .where(eq(leaveTypes.orgId, s.actor.orgId));
  const versions = await t.tx
    .select({ id: leaveTypeVersions.id, paid: leaveTypeVersions.paid })
    .from(leaveTypeVersions)
    .where(eq(leaveTypeVersions.orgId, s.actor.orgId));
  const cancellations = await t.tx
    .select()
    .from(leaveCancellations)
    .where(
      and(
        eq(leaveCancellations.orgId, s.actor.orgId),
        inArray(leaveCancellations.status, [...WAITING_STATUSES]),
        inArray(
          leaveCancellations.requestId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const docs = await t.tx
    .select({ ownerId: documentsTable.ownerEntityId, n: sql<number>`count(*)::int` })
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.orgId, s.actor.orgId),
        eq(documentsTable.ownerEntityType, REQUEST_OWNER_TYPE),
        inArray(
          documentsTable.ownerEntityId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .groupBy(documentsTable.ownerEntityId);
  const codeOf = new Map(codes.map((c) => [c.id, c.code]));
  const categoryOf = new Map(codes.map((c) => [c.id, c.category]));
  const paidOf = new Map(versions.map((v) => [v.id, v.paid]));
  const docOf = new Map(docs.map((d) => [d.ownerId, d.n]));
  const today = await orgToday(s);
  const owed = await certificatesOwed(t, rows, today);
  const cancelApprovals = new Map<string, string | null>();
  for (const c of cancellations)
    cancelApprovals.set(c.id, await approvalOf(s, [CANCELLATION_ENTITY], c.id));
  return decorated.map((row) => {
    const pending = cancellations.find((c) => c.requestId === row.id);
    return {
      ...row,
      typeCode: codeOf.get(row.leaveTypeId) ?? '',
      typeCategory: categoryOf.get(row.leaveTypeId) ?? 'custom',
      paid: paidOf.get(row.leaveTypeVersionId) ?? true,
      pendingCancellation: pending
        ? {
            id: pending.id,
            cancelFrom: pending.cancelFrom,
            approvalRequestId: cancelApprovals.get(pending.id) ?? null,
          }
        : null,
      documentCount: docOf.get(row.id) ?? 0,
      medicalDue: owed.medical.get(row.id) ?? null,
      fitnessDue: owed.fitness.get(row.id) ?? null,
      phase:
        effectiveEnd(row) < today
          ? ('past' as const)
          : row.fromDate <= today
            ? ('started' as const)
            : ('upcoming' as const),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// What attendance reads

/** The leave provider registered with attendance: approved leave, one entry per counted day. */
export async function leaveProvider(
  s: ScopedSession,
  query: { personIds: readonly string[]; from: string; to: string },
): Promise<LeaveEntry[]> {
  if (query.personIds.length === 0) return [];
  const rows = await s.tx
    .select({
      personId: leaveRequests.personId,
      breakdown: leaveRequests.breakdown,
      effectiveTo: leaveRequests.effectiveTo,
      toDate: leaveRequests.toDate,
      typeName: leaveTypes.name,
    })
    .from(leaveRequests)
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(
      and(
        eq(leaveRequests.orgId, s.actor.orgId),
        eq(leaveRequests.status, 'approved'),
        inArray(leaveRequests.personId, [...query.personIds]),
        lte(leaveRequests.fromDate, query.to),
        gte(leaveRequests.toDate, query.from),
      ),
    );
  const out = new Map<string, LeaveEntry>();
  for (const row of rows) {
    const last = row.effectiveTo ?? row.toDate;
    for (const day of row.breakdown) {
      if (day.milliDays <= 0 || day.date < query.from || day.date > query.to || day.date > last)
        continue;
      const key = `${row.personId}|${day.date}`;
      const have = out.get(key);
      // Two half days of different leave on one day make a full day.
      out.set(key, {
        personId: row.personId,
        date: day.date,
        portion: have ? 'full' : (day.portion as LeaveEntry['portion']),
        label: have ? `${have.label}, ${row.typeName}` : row.typeName,
      });
    }
  }
  return [...out.values()];
}

// ---------------------------------------------------------------------------------------------
// Approval

async function notifyPerson(
  t: ScopedSession,
  personId: string,
  outcome: string,
  from: string,
  to: string,
): Promise<void> {
  const [person] = await t.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, t.actor.orgId), eq(people.id, personId)));
  if (!person?.userId) return;
  try {
    await notify(t, {
      event: leaveEvents.decided,
      recipients: [person.userId],
      vars: { outcome, from, to },
      link: { path: '/staff/leave' },
    });
  } catch (error) {
    // A notification problem never undoes a decision.
    if (!(error instanceof DomainError)) throw error;
  }
}

async function lockRequest(t: ScopedSession, id: string): Promise<LeaveRequestRow> {
  const [row] = await t.tx
    .select()
    .from(leaveRequests)
    .where(and(eq(leaveRequests.orgId, t.actor.orgId), eq(leaveRequests.id, id)))
    .for('update');
  if (!row) throw new ValidationError('errors.leave.notFound');
  return row;
}

/** Whether approved leave can be ended from a day; one request to end it waits at a time. */
async function assertCanEndEarly(
  t: ScopedSession,
  row: LeaveRequestRow,
  input: { cancelFrom: string; today: string; except?: string },
): Promise<void> {
  if (row.status !== 'approved') throw new ConflictError('errors.leave.notCancellable');
  if (input.today < row.fromDate) throw new ConflictError('errors.leave.notStarted');
  if (
    !isDate(input.cancelFrom) ||
    input.cancelFrom < input.today ||
    input.cancelFrom > effectiveEnd(row)
  ) {
    throw new ValidationError('errors.leave.badCancelDate');
  }
  const [open] = await t.tx
    .select({ id: leaveCancellations.id })
    .from(leaveCancellations)
    .where(
      and(
        eq(leaveCancellations.orgId, t.actor.orgId),
        eq(leaveCancellations.requestId, row.id),
        inArray(leaveCancellations.status, [...WAITING_STATUSES]),
        input.except ? ne(leaveCancellations.id, input.except) : undefined,
      ),
    );
  if (open) throw new ConflictError('errors.leave.earlyEndWaiting');
  await assertOpenDays(t, row, input.cancelFrom);
}

/**
 * A request sent back and sent again is checked as a new one would be: the rules, the balance and
 * the person's other leave may all have changed. What HR set aside when filing it stays set aside.
 */
async function recheckRequest(
  t: ScopedSession,
  row: LeaveRequestRow,
  options: { now: Date; atApproval?: boolean },
): Promise<void> {
  await lockPerson(t, row.personId);
  const d = row.details;
  const result = await evaluateLeave(
    t,
    row.personId,
    {
      leaveTypeId: row.leaveTypeId,
      fromDate: row.fromDate,
      toDate: row.toDate,
      startPortion: row.startPortion as Portion,
      endPortion: row.endPortion as Portion,
      reason: row.reason,
      extendsRequestId: row.extendsRequestId,
      eventDate: d.eventDate,
      relation: d.relation,
      caseCode: d.caseCode,
      toldAt: d.toldAt,
      toldNote: d.toldNote,
    },
    {
      today: await orgToday(t, options.now),
      now: options.now,
      excludeRequestId: row.id,
      atApproval: options.atApproval ?? false,
    },
  );
  const setAside = new Set(d.override?.problems.map((x) => x.code));
  // The manager was told in time, or HR set it aside, when it was filed: filing was the telling.
  setAside.add('errors.leave.tellMissing').add('errors.leave.toldLate');
  const refused = result.problems.filter((x) => !setAside.has(x.code));
  if (refused.length > 0) throwFirst(refused);
}

/** Declares the request and cancellation approval entities once, at import. */
export function registerRequestApprovals(): void {
  // One set of handlers for the four routes a request can be decided by. Each is declared by name.
  const handlers = requestDecision();
  defineApprovalEntity({
    entityType: REQUEST_ENTITY,
    subject: 'person',
    readPermission: p['leave.request.read'],
    systemWithdrawable: true,
    ...handlers,
  });
  defineApprovalEntity({
    entityType: TWO_STEP_ENTITY,
    subject: 'person',
    readPermission: p['leave.request.read'],
    systemWithdrawable: true,
    ...handlers,
  });
  defineApprovalEntity({
    entityType: OVERRIDE_ENTITY,
    subject: 'person',
    readPermission: p['leave.request.read'],
    systemWithdrawable: true,
    ...handlers,
  });
  defineApprovalEntity({
    entityType: OVERRIDE_TWO_STEP_ENTITY,
    subject: 'person',
    readPermission: p['leave.request.read'],
    systemWithdrawable: true,
    ...handlers,
  });
  defineCancellationDecision();
}

/** The request a decision is about, pending again if it was sent back and resubmitted. */
async function decidedRequest(t: ScopedSession, id: string): Promise<LeaveRequestRow> {
  const row = await lockRequest(t, id);
  return reopen(row, () => t.update(requestsResource, id, { status: 'pending' }));
}

/** The same for a request to end leave early. */
async function reopenCancellation(t: ScopedSession, id: string): Promise<void> {
  const [row] = await t.tx
    .select({ status: leaveCancellations.status })
    .from(leaveCancellations)
    .where(and(eq(leaveCancellations.orgId, t.actor.orgId), eq(leaveCancellations.id, id)));
  if (row) await reopen(row, () => t.update(cancellationsResource, id, { status: 'pending' }));
}

type RequestHandlers = Pick<
  Parameters<typeof defineApprovalEntity>[0],
  'onApproved' | 'onRejected' | 'onSentBack' | 'onWithdrawn' | 'onResubmitted'
>;

function requestDecision(): RequestHandlers {
  return {
    onResubmitted: async ({ trusted, request }) => {
      const row = await decidedRequest(trusted, request.entityId);
      await recheckRequest(trusted, row, { now: clockNow() });
    },
    onApproved: async ({ session, trusted, request }) => {
      // One resubmitted before resubmissions were checked is checked here instead.
      const filed = await lockRequest(trusted, request.entityId);
      if (filed.status === 'sent_back') {
        await recheckRequest(trusted, filed, { now: clockNow(), atApproval: true });
      }
      const row = await decidedRequest(trusted, request.entityId);
      if (row.status !== 'pending') throw new ConflictError('errors.leave.notPending');
      // The decision may come days after the request: check again what could have changed.
      const [version] = await trusted.tx
        .select()
        .from(leaveTypeVersions)
        .where(eq(leaveTypeVersions.id, row.leaveTypeVersionId));
      const [type] = await trusted.tx
        .select()
        .from(leaveTypes)
        .where(eq(leaveTypes.id, row.leaveTypeId));
      const directory = await loadDirectory(trusted, [row.personId], row.fromDate, row.fromDate);
      const seat = directory.seatOf(row.personId, row.fromDate);
      const policy = readLeavePolicy(await policyBook(trusted), {
        gradeCode: seat?.gradeCode ?? null,
        typeCode: type!.code,
        date: row.fromDate,
      });
      for (const d of row.breakdown) {
        if (
          d.milliDays > 0 &&
          (await isPeriodLocked(trusted, { personId: row.personId, date: d.date }))
        ) {
          throw new ConflictError('errors.leave.periodClosed');
        }
      }
      const override = row.details.override;
      if (row.documentRequired) {
        const papers = await papersOf(trusted, [row.id]);
        if (!papers.medical.has(row.id)) {
          throw new ValidationError('errors.leave.documentRequired');
        }
      }
      const lines = (await ledgerLines(trusted, row.personId, row.leaveTypeId)).map((x) => x.line);
      const tracked =
        lines.length > 0 ||
        version!.accrues ||
        type!.category === 'comp_off' ||
        type!.category === 'rotation' ||
        (policy?.balanceCheck ?? false);
      // Days off counted because of a neighbour that no longer stands are not taken.
      const partners = await bridgePartners(trusted, row.breakdown);
      const stale = row.breakdown.filter(
        (d) => d.bridge && !bridgeStands(d.date, partners.get(d.bridge)),
      );
      const taken = row.milliDays - stale.reduce((sum, d) => sum + d.milliDays, 0);
      const overBalance = override?.problems.some((x) => x.code === 'errors.leave.insufficient');
      if ((policy?.balanceCheck || type!.category === 'rotation') && !overBalance) {
        const check = checkBalance({
          mode: 'block',
          availableMilli: availableMilli(lines, row.fromDate),
          pendingMilli: 0,
          requestedMilli: taken,
        });
        if (!check.ok) throw new ConflictError('errors.leave.insufficient');
      }
      await trusted.update(requestsResource, row.id, { status: 'approved', decidedAt: new Date() });
      if (tracked && taken > 0) {
        await postLedgerEntry(trusted, {
          personId: row.personId,
          leaveTypeId: row.leaveTypeId,
          kind: 'debit',
          milliDays: -taken,
          effectiveOn: row.fromDate,
          sourceType: 'request',
          sourceId: row.id,
          idempotencyKey: `request:${row.id}`,
          explanation: [
            {
              code: 'request.debit',
              params: { from: row.fromDate, to: row.toDate, milliDays: taken },
              versionIds: row.policyVersionIds,
            },
          ],
          versionIds: row.policyVersionIds,
          legalEntityId: row.legalEntityId,
          departmentId: row.departmentId,
          createdBy: session.actor.userId,
        });
      }
      if (!version!.paid) {
        await recordLeaveLossOfPay(
          trusted,
          { ...row, breakdown: row.breakdown.filter((d) => !stale.includes(d)) },
          session.actor.userId,
        );
      }
      await recomputeAttendance(trusted, {
        personIds: [row.personId],
        from: row.fromDate,
        to: row.toDate,
      });
      await notifyPerson(trusted, row.personId, 'approved', row.fromDate, row.toDate);
    },
    onRejected: async ({ trusted, request }) => {
      const row = await decidedRequest(trusted, request.entityId);
      await trusted.update(requestsResource, row.id, { status: 'rejected', decidedAt: new Date() });
      await releaseBridges(trusted, row, { today: await orgToday(trusted), actorUserId: null });
      await notifyPerson(trusted, row.personId, 'rejected', row.fromDate, row.toDate);
    },
    onSentBack: async ({ trusted, request }) => {
      await decidedRequest(trusted, request.entityId);
      await trusted.update(requestsResource, request.entityId, { status: 'sent_back' });
    },
    onWithdrawn: async ({ trusted, request }) => {
      const row = await lockRequest(trusted, request.entityId);
      await trusted.update(requestsResource, request.entityId, {
        status: 'withdrawn',
        decidedAt: new Date(),
      });
      await releaseBridges(trusted, row, { today: await orgToday(trusted), actorUserId: null });
    },
  };
}

function defineCancellationDecision(): void {
  defineApprovalEntity({
    entityType: CANCELLATION_ENTITY,
    subject: 'person',
    readPermission: p['leave.request.read'],
    onResubmitted: async ({ trusted, request }) => {
      await reopenCancellation(trusted, request.entityId);
      const [cancellation] = await trusted.tx
        .select()
        .from(leaveCancellations)
        .where(
          and(
            eq(leaveCancellations.orgId, trusted.actor.orgId),
            eq(leaveCancellations.id, request.entityId),
          ),
        );
      if (!cancellation) throw new ValidationError('errors.leave.notFound');
      await lockPerson(trusted, cancellation.personId);
      await assertCanEndEarly(trusted, await lockRequest(trusted, cancellation.requestId), {
        cancelFrom: cancellation.cancelFrom,
        today: await orgToday(trusted, clockNow()),
        except: cancellation.id,
      });
    },
    onApproved: async ({ session, trusted, request }) => {
      await reopenCancellation(trusted, request.entityId);
      const [cancellation] = await trusted.tx
        .select()
        .from(leaveCancellations)
        .where(
          and(
            eq(leaveCancellations.orgId, trusted.actor.orgId),
            eq(leaveCancellations.id, request.entityId),
          ),
        )
        .for('update');
      if (!cancellation) throw new ValidationError('errors.leave.notFound');
      const row = await lockRequest(trusted, cancellation.requestId);
      if (row.status !== 'approved') throw new ConflictError('errors.leave.notCancellable');
      await assertOpenDays(trusted, row, cancellation.cancelFrom);
      const today = await orgToday(trusted);
      const whole = cancellation.cancelFrom <= row.fromDate;
      if (whole) await trusted.update(requestsResource, row.id, { status: 'cancelled' });
      else
        await trusted.update(requestsResource, row.id, {
          effectiveTo: addDays(cancellation.cancelFrom, -1),
        });
      const released = await releaseDays(trusted, row, {
        fromDate: cancellation.cancelFrom,
        key: `release:${cancellation.id}`,
        today,
        actorUserId: session.actor.userId,
      });
      await releaseBridges(trusted, row, { today, actorUserId: session.actor.userId });
      await trusted.update(cancellationsResource, cancellation.id, {
        status: 'approved',
        decidedAt: new Date(),
      });
      await trusted.audit({
        action: 'leave.request.end_early',
        entityType: AUDIT.request,
        entityId: row.id,
        after: { cancelFrom: cancellation.cancelFrom, releasedMilli: released },
      });
      await notifyPerson(trusted, row.personId, 'ended early', cancellation.cancelFrom, row.toDate);
    },
    onRejected: async ({ trusted, request }) => {
      await reopenCancellation(trusted, request.entityId);
      await trusted.update(cancellationsResource, request.entityId, {
        status: 'rejected',
        decidedAt: new Date(),
      });
    },
    onSentBack: async ({ trusted, request }) => {
      await reopenCancellation(trusted, request.entityId);
      await trusted.update(cancellationsResource, request.entityId, { status: 'sent_back' });
    },
    onWithdrawn: async ({ trusted, request }) => {
      await trusted.update(cancellationsResource, request.entityId, {
        status: 'withdrawn',
        decidedAt: new Date(),
      });
    },
  });
}

export interface LeaveRequestMatch {
  id: string;
  personName: string;
  typeName: string;
  fromDate: string;
  toDate: string;
  status: LeaveRequestRow['status'];
  /** The viewer's own request (it opens under "My leave"). */
  mine: boolean;
}

/**
 * Global search (UI-07): leave requests in the viewer's read scope (the rule of
 * `listLeaveRequests`) where the person's name and the leave type hold every word, latest leave
 * first. The reason is not searched. One statement. `words` are lower case.
 */
export async function findLeaveRequests(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<LeaveRequestMatch[]> {
  const read = p['leave.request.read'];
  if (words.length === 0 || !hasPermission(s.actor, read)) return [];
  const scope = await s.where(requestsResource, read);
  const text = sql`lower(concat_ws(' ', ${people.fullName}, ${leaveTypes.name}))`;
  const rows = await s.tx
    .select({
      id: leaveRequests.id,
      personName: people.fullName,
      typeName: leaveTypes.name,
      fromDate: leaveRequests.fromDate,
      toDate: leaveRequests.toDate,
      effectiveTo: leaveRequests.effectiveTo,
      status: leaveRequests.status,
      mine: sql<boolean>`coalesce(${people.userId} = ${s.actor.userId}, false)`,
    })
    .from(leaveRequests)
    .innerJoin(people, eq(people.id, leaveRequests.personId))
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(and(scope, ...words.map((word) => sql`strpos(${text}, ${word}) > 0`)))
    .orderBy(desc(leaveRequests.fromDate), desc(leaveRequests.createdAt))
    .limit(limit);
  return rows.map(({ effectiveTo, ...row }) => ({ ...row, toDate: effectiveTo ?? row.toDate }));
}
