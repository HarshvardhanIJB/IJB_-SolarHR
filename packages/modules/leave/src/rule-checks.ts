import { and, eq, inArray, ne } from '@solarhr/db/orm';
import { leaveRequests, leaveTypes } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { zonedMs } from '@solarhr/module-attendance/client';
import type { PersonCalendar } from './calendar';
import {
  COUNTRY,
  MATERNITY_PACK,
  type MaternityCase,
  MATERNITY_CASES,
  WAITING_STATUSES,
} from './constants';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { heldEncashmentMilli } from './encashment';
import { ledgerLines } from './ledger';
import { policyBook, readLeavePolicy } from './policy';
import {
  availableMilli,
  bridgeStands,
  checkNotice,
  checkToldManager,
  isJoined,
  occasionProblems,
  readTypeRules,
  stretchOf,
  type Portion,
  type Span,
  type TypeRules,
} from './pure';
import type { PersonFacts } from './person';
import { unclosedYearEndMilli } from './year-end';

/*
 * The checks of the company's rules on a leave type (notice, joined requests, what must be used up
 * first, occasions), on top of the policy pack's. Each refusal carries the figures that say what
 * would be allowed.
 */

export interface RuleProblem {
  code: string;
  params?: Record<string, number | string>;
}

/** A request of the person that is waiting or approved, as the rules see it. */
export interface RequestSpan extends Span {
  countedDates: string[];
  eventDate: string | null;
}

/** Every waiting, sent-back or approved request of a person, as spans. */
export async function requestSpans(
  t: ScopedSession,
  personId: string,
  excludeRequestId?: string,
): Promise<RequestSpan[]> {
  const rows = await t.tx
    .select({ r: leaveRequests, code: leaveTypes.code })
    .from(leaveRequests)
    .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.leaveTypeId))
    .where(
      and(
        eq(leaveRequests.orgId, t.actor.orgId),
        eq(leaveRequests.personId, personId),
        inArray(leaveRequests.status, [...WAITING_STATUSES, 'approved']),
        excludeRequestId ? ne(leaveRequests.id, excludeRequestId) : undefined,
      ),
    );
  const byId = new Map(rows.map(({ r }) => [r.id, r]));
  return rows.map(({ r, code }) => {
    const end = r.effectiveTo ?? r.toDate;
    const counted = r.breakdown.filter(
      (d) =>
        d.milliDays > 0 && (d.bridge ? bridgeStands(d.date, byId.get(d.bridge)) : d.date <= end),
    );
    return {
      id: r.id,
      typeCode: code,
      fromDate: r.fromDate,
      toDate: end,
      startPortion: r.startPortion as Portion,
      endPortion: r.effectiveTo !== null ? ('full' as const) : (r.endPortion as Portion),
      milliDays: counted.reduce((sum, d) => sum + d.milliDays, 0),
      countedDates: counted.map((d) => d.date),
      eventDate: r.details.eventDate ?? null,
    };
  });
}

export interface MaternityFigures {
  days: Record<MaternityCase, number>;
  noticeDays: number;
  versionId: string;
}

/** The statutory maternity figures in force, or null when the pack has none. */
export async function maternityFigures(
  t: ScopedSession,
  date: string,
): Promise<MaternityFigures | null> {
  const book = await policyBook(t);
  try {
    const resolution = book.resolve(MATERNITY_PACK, { date, scope: { country: COUNTRY } });
    const whole = (field: string) => {
      const value = resolution.count(field);
      return Number(value.n / value.d);
    };
    return {
      days: {
        birth: whole('full_weeks') * 7,
        reduced: whole('reduced_weeks') * 7,
        miscarriage: whole('miscarriage_weeks') * 7,
      },
      noticeDays: whole('notice_weeks') * 7,
      versionId: resolution.versionId,
    };
  } catch {
    return null;
  }
}

export const isMaternityCase = (value: string): value is MaternityCase =>
  (MATERNITY_CASES as readonly string[]).includes(value);

export interface RuleCheckInput {
  personId: string;
  facts: PersonFacts;
  typeCode: string;
  gradeCode: string | null;
  /** The rules in force for the request, maternity figures already applied. */
  rules: TypeRules;
  maxConsecutiveMilli: number;
  subject: Span;
  spans: readonly RequestSpan[];
  calendar: PersonCalendar;
  today: string;
  now: Date;
  details: {
    eventDate?: string | undefined;
    relation?: string | undefined;
    toldAt?: string | undefined;
  };
  atApproval: boolean;
}

export interface RuleCheckResult {
  problems: RuleProblem[];
  /** The request with every request of its type joined to it, in thousandths. */
  stretchMilli: number;
}

export async function checkTypeRules(
  t: ScopedSession,
  input: RuleCheckInput,
): Promise<RuleCheckResult> {
  const { rules, subject, spans, calendar, typeCode } = input;
  const problems: RuleProblem[] = [];
  const stretch = stretchOf(subject, spans, calendar.isOff, (s) => s.typeCode === typeCode);
  const members = [subject, ...stretch.others];

  if (
    rules.stretchAcrossRequests &&
    input.maxConsecutiveMilli > 0 &&
    stretch.others.length > 0 &&
    stretch.milliDays > input.maxConsecutiveMilli
  ) {
    const already = stretch.milliDays - subject.milliDays;
    problems.push({
      code: 'stretchTooLong',
      params: {
        days: input.maxConsecutiveMilli / 1000,
        alreadyMilli: already,
        leftMilli: Math.max(0, input.maxConsecutiveMilli - already),
        from: stretch.from,
        to: stretch.to,
      },
    });
  }

  const types = await listLeaveTypes(t, { asOf: subject.fromDate, includeInactive: true });
  const rulesOf = new Map(types.map((x) => [x.code, readTypeRules(x.version?.rules)]));
  const nameOf = new Map(types.map((x) => [x.code, x.name]));
  const barred = (code: string) =>
    code !== typeCode &&
    ((rules.notWith?.includes(code) ?? false) ||
      (rulesOf.get(code)?.notWith?.includes(typeCode) ?? false));
  const clash = spans.find(
    (s) => barred(s.typeCode) && members.some((m) => isJoined(m, s, calendar.isOff)),
  );
  if (clash) {
    problems.push({
      code: 'joinedType',
      params: {
        type: nameOf.get(clash.typeCode) ?? clash.typeCode,
        from: clash.fromDate,
        to: clash.toDate,
      },
    });
  }

  // Paid leave that has to be used up first.
  const left: string[] = [];
  const book = (rules.afterExhausted ?? []).length > 0 ? await policyBook(t) : null;
  for (const code of rules.afterExhausted ?? []) {
    const other = types.find((x) => x.code === code);
    if (!other?.version || typeIneligibility(other.version, input.facts)) continue;
    const lines = (await ledgerLines(t, input.personId, other.id)).map((x) => x.line);
    const waiting = await t.tx
      .select({ milli: leaveRequests.milliDays })
      .from(leaveRequests)
      .where(
        and(
          eq(leaveRequests.orgId, t.actor.orgId),
          eq(leaveRequests.personId, input.personId),
          eq(leaveRequests.leaveTypeId, other.id),
          inArray(leaveRequests.status, [...WAITING_STATUSES]),
        ),
      );
    const policy = readLeavePolicy(book!, {
      gradeCode: input.gradeCode,
      typeCode: code,
      date: subject.fromDate,
    });
    // The same figure a request for that type is checked against: approved leave is already
    // debited, and days waiting, held to be paid or about to lapse cannot be taken either.
    const usable =
      availableMilli(lines, subject.fromDate) -
      waiting.reduce((sum, r) => sum + r.milli, 0) -
      (await heldEncashmentMilli(t, input.personId, other.id)) -
      (await unclosedYearEndMilli(t, {
        personId: input.personId,
        leaveTypeId: other.id,
        capMilli: policy?.capMilli ?? 0,
        from: subject.fromDate,
      }));
    const smallest = other.version.halfDaysAllowed ? 500 : 1000;
    if (usable >= smallest) left.push(`${other.name} (${usable / 1000})`);
  }
  if (left.length > 0) problems.push({ code: 'exhaustFirst', params: { types: left.join(', ') } });

  const occasional =
    rules.confirmedOnly ||
    rules.maxOccasions !== undefined ||
    rules.eventWithinDays !== undefined ||
    rules.daysPerOccasion !== undefined ||
    (rules.relations?.length ?? 0) > 0;
  if (occasional) {
    problems.push(
      ...occasionProblems({
        rules,
        confirmed:
          !!input.facts.confirmationDate && input.facts.confirmationDate <= subject.fromDate,
        fromDate: subject.fromDate,
        eventDate: input.details.eventDate ?? null,
        relation: input.details.relation ?? null,
        milliDays: subject.milliDays,
        prior: spans.filter((s) => s.typeCode === typeCode),
      }),
    );
  }

  // Asking ahead: judged when the request is made, not when it is decided.
  if (!input.atApproval) {
    if (rules.emergency) {
      // `YYYY-MM-DDTHH:MM` in the organisation's own time.
      const said = input.details.toldAt;
      const toldAt = said
        ? new Date(zonedMs(said.slice(0, 10), said.slice(11, 16), calendar.timeZone))
        : null;
      const told = checkToldManager({
        withinHours: rules.emergency.toldWithinHours,
        now: input.now,
        shiftStart: calendar.shiftStart(subject.fromDate),
        toldAt: toldAt && !Number.isNaN(toldAt.getTime()) ? toldAt : null,
      });
      if (told) {
        problems.push({ code: told, params: { hours: rules.emergency.toldWithinHours } });
      }
    } else if (rules.notice && rules.notice.length > 0) {
      const short = checkNotice({
        tiers: rules.notice,
        milliDays: subject.milliDays,
        fromDate: subject.fromDate,
        today: input.today,
        now: input.now,
        shiftStart: calendar.shiftStart,
        isOff: calendar.isOff,
      });
      if (short) problems.push({ code: 'shortNotice', params: { ...short } });
    }
  }
  return { problems, stretchMilli: stretch.milliDays };
}
