import { and, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { employments, leaveLedgerEntries, leaveLossOfPay } from '@solarhr/db';
import {
  AccessDeniedError,
  ValidationError,
  hasPermission,
  type ScopedSession,
} from '@solarhr/core';
import { dailyRecords, loadDirectory } from '@solarhr/module-attendance';
import { personCalendar } from './calendar';
import { now as clockNow } from './clock';
import { AUDIT } from './constants';
import { listLeaveTypes, typeIneligibility } from './leave-types';
import { ledgerLines, postLedgerEntry } from './ledger';
import { leavePermissions as p } from './permissions';
import { orgToday, personFacts, trustedSession } from './person';
import { accrualSegments, policyBook, readLeavePolicy } from './policy';
import { readLeaveSettings } from './settings';
import {
  accrueForPeriod,
  addDays,
  applyRounding,
  isDate,
  leaveYearOf,
  maxDate,
  pausedDates,
  periodsStartingBetween,
  readTypeRules,
  sumBalance,
  workedCredit,
  type AccrualPeriod,
  type AccrualResult,
  type LeaveYear,
  type PolicySegment,
  type TypeRules,
} from './pure';

/*
 * Leave accrual (LVE-03). For every person and every leave type that accrues, each period (month,
 * quarter or year, as the policy says) from the joining date gets one credit, computed by the pure
 * accrual function from the policy of the person's grade and the rule versions in force on each day.
 * The ledger's idempotency key (person, type, period start, frequency) makes a second run, or a late
 * one, add nothing: a period is credited once. Credits are dated the start of the period, or the
 * joining date when that is later. A rule change after a period was credited does not top it up
 * (corrections are manual adjustments).
 */

export interface AccrualSummary {
  people: number;
  credited: number;
  skipped: number;
  milliDays: number;
}

/** The days on which accrual is stopped for a person by leave without pay. */
async function pausedFor(
  t: ScopedSession,
  input: {
    personId: string;
    rule: NonNullable<TypeRules['pause']>;
    year: LeaveYear;
    upTo: string;
  },
): Promise<Set<string>> {
  const rows = await t.tx
    .select({
      date: leaveLossOfPay.workDate,
      kind: leaveLossOfPay.kind,
      milli: leaveLossOfPay.milliDays,
    })
    .from(leaveLossOfPay)
    .where(
      and(eq(leaveLossOfPay.orgId, t.actor.orgId), eq(leaveLossOfPay.personId, input.personId)),
    );
  const lwp = new Map<string, number>();
  for (const row of rows) {
    lwp.set(row.date, (lwp.get(row.date) ?? 0) + (row.kind === 'entry' ? row.milli : -row.milli));
  }
  for (const [date, milli] of lwp) if (milli <= 0) lwp.delete(date);
  if (lwp.size === 0) return new Set();
  const calendar = await personCalendar(
    t,
    input.personId,
    addDays(input.year.from, -400),
    input.upTo,
  );
  return pausedDates({
    rule: input.rule,
    lwp,
    isOff: calendar.isOff,
    yearFrom: input.year.from,
    yearTo: input.year.to,
    upTo: input.upTo,
  });
}

const WORKED: Record<string, number> = {
  present: 1000,
  work_from_home: 1000,
  on_duty: 1000,
  half_day: 500,
};

/** One day for every N days worked in the leave year so far, less what it has already credited. */
async function accrueByDaysWorked(
  t: ScopedSession,
  input: {
    personId: string;
    perDays: number;
    period: AccrualPeriod;
    year: LeaveYear;
    segments: readonly PolicySegment[];
    balanceMilli: number;
    creditedMilli: number;
    paused: ReadonlySet<string> | undefined;
  },
): Promise<AccrualResult> {
  const last = input.segments[input.segments.length - 1];
  const versionIds = [...new Set(input.segments.flatMap((x) => x.versionIds))];
  if (!last || !last.eligible) return { milli: 0, explanation: [], versionIds };
  const records = await dailyRecords(t, {
    personIds: [input.personId],
    from: input.year.from,
    to: input.period.to,
  });
  const worked = records
    .filter((r) => !input.paused?.has(r.workDate))
    .reduce((sum, r) => sum + (WORKED[r.status] ?? 0), 0);
  const credit = workedCredit({
    workedMilliInYear: worked,
    perDays: input.perDays,
    creditedMilliInYear: input.creditedMilli,
    round: (num, den) => applyRounding(num, den, last.rounding),
    roomMilli: last.capMilli > 0 ? last.capMilli - input.balanceMilli : null,
  });
  return {
    milli: credit.creditMilli,
    explanation: [
      {
        code: 'accrual.days_worked',
        params: { workedMilli: worked, perDays: input.perDays },
        versionIds,
      },
    ],
    versionIds,
  };
}

/**
 * Credits accrual for periods starting between `from` and `to` (the organisation's dates), for
 * `personIds` or everyone employed in the range. Needs `leave.accrual.run` (the worker runs as the system).
 */
export async function runAccrual(
  s: ScopedSession,
  input: { from: string; to: string; personIds?: readonly string[] },
  options: { now?: Date } = {},
): Promise<AccrualSummary> {
  if (!hasPermission(s.actor, p['leave.accrual.run'])) throw new AccessDeniedError();
  if (!isDate(input.from) || !isDate(input.to) || input.to < input.from) {
    throw new ValidationError('errors.leave.badRange');
  }
  const t = trustedSession(s);
  const today = await orgToday(s, options.now ?? clockNow());
  const to = input.to > today ? today : input.to;
  const summary: AccrualSummary = { people: 0, credited: 0, skipped: 0, milliDays: 0 };
  if (to < input.from) return summary;

  const types = (await listLeaveTypes(t, { asOf: to })).filter((x) => x.version?.accrues);
  if (types.length === 0) return summary;
  const employed = await t.tx
    .selectDistinct({ id: employments.personId })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, s.actor.orgId),
        lte(employments.startDate, to),
        or(isNull(employments.endDate), gte(employments.endDate, input.from)),
        input.personIds?.length ? inArray(employments.personId, [...input.personIds]) : undefined,
      ),
    );
  const ids = employed.map((e) => e.id);
  summary.people = ids.length;
  if (ids.length === 0) return summary;

  const book = await policyBook(t);
  const { yearStartMonth } = await readLeaveSettings(t);
  const facts = await personFacts(t, ids, to);
  // Segments need the grade on every day of a period, which can start a year before `from`.
  const directory = await loadDirectory(t, ids, addDays(input.from, -400), to);
  const existing = new Set(
    (
      await t.tx
        .select({ key: leaveLedgerEntries.idempotencyKey })
        .from(leaveLedgerEntries)
        .where(
          and(
            eq(leaveLedgerEntries.orgId, s.actor.orgId),
            eq(leaveLedgerEntries.sourceType, 'accrual'),
            inArray(leaveLedgerEntries.personId, ids),
          ),
        )
    ).map((r) => r.key),
  );

  for (const personId of ids) {
    const person = facts.get(personId);
    if (!person?.joinDate) continue;
    const all = await ledgerLines(t, personId);
    const gradeAt = (date: string) => directory.seatOf(personId, date)?.gradeCode ?? null;
    const firstDay = maxDate(input.from, person.joinDate);
    const gradeNow = gradeAt(person.exitDate && person.exitDate < to ? person.exitDate : to);
    for (const type of types) {
      const version = type.version!;
      if (typeIneligibility(version, person)) continue;
      const frequencyPolicy = readLeavePolicy(book, {
        gradeCode: gradeNow ?? gradeAt(firstDay),
        typeCode: type.code,
        date: to,
      });
      if (!frequencyPolicy) continue;
      const rules = readTypeRules(version.rules);
      // Credits that depend on what happened in the period are made after it, never in advance.
      const inArrears = !!rules.daysWorked || !!rules.pause;
      // A period is credited from its first day, so the period that contains the joining date counts too.
      const periods = periodsStartingBetween(
        frequencyPolicy.frequency,
        addDays(firstDay, -366),
        to,
        yearStartMonth,
      ).filter(
        (period) =>
          period.to >= firstDay && period.to >= input.from && (!inArrears || period.to < today),
      );
      // An opening balance brought over from earlier records is the balance at the end of its date:
      // accrual starts the day after it and never backfills across it.
      const openingOn = all
        .filter((x) => x.row.leaveTypeId === type.id && x.row.kind === 'opening')
        .map((x) => x.row.effectiveOn)
        .sort()
        .at(-1);
      for (const period of periods) {
        if (openingOn && period.from <= openingOn) continue;
        const key = `accrual:${personId}:${type.id}:${period.from}:${frequencyPolicy.frequency}`;
        if (existing.has(key)) continue;
        const segments = accrualSegments(book, {
          typeCode: type.code,
          accrues: version.accrues,
          from: period.from,
          to: period.to,
          gradeAt: (date) => gradeAt(date) ?? gradeAt(firstDay),
          addDays,
        });
        const mine = all.filter((x) => x.row.leaveTypeId === type.id);
        const lines = mine.map((x) => x.line);
        const year = leaveYearOf(period.from, yearStartMonth);
        const paused = rules.pause
          ? await pausedFor(t, { personId, rule: rules.pause, year, upTo: period.to })
          : undefined;
        const balanceMilli = sumBalance(lines.filter((l) => l.effectiveOn <= period.from));
        const result = rules.daysWorked
          ? await accrueByDaysWorked(t, {
              personId,
              perDays: rules.daysWorked.perDays,
              period,
              year,
              segments,
              balanceMilli,
              paused,
              creditedMilli: mine
                .filter(
                  (x) =>
                    x.line.kind === 'credit' &&
                    x.line.effectiveOn >= year.from &&
                    x.line.effectiveOn <= period.to,
                )
                .reduce((sum, x) => sum + x.line.milliDays, 0),
            })
          : accrueForPeriod({
              period,
              joinDate: person.joinDate,
              exitDate: person.exitDate,
              segments,
              balanceMilli,
              ...(paused ? { paused } : {}),
            });
        if (result.milli <= 0) {
          summary.skipped += 1;
          continue;
        }
        const effectiveOn = rules.daysWorked ? period.to : maxDate(period.from, person.joinDate);
        const seat = directory.seatOf(personId, effectiveOn);
        const posted = await postLedgerEntry(t, {
          personId,
          leaveTypeId: type.id,
          kind: 'credit',
          milliDays: result.milli,
          effectiveOn,
          sourceType: 'accrual',
          idempotencyKey: key,
          explanation: [
            {
              code: 'accrual.period',
              params: { from: period.from, to: period.to, frequency: frequencyPolicy.frequency },
              versionIds: result.versionIds,
            },
            ...result.explanation,
          ],
          versionIds: result.versionIds,
          legalEntityId: seat?.legalEntityId ?? null,
          departmentId: seat?.departmentId ?? null,
          createdBy: null,
        });
        existing.add(key);
        if (!posted.duplicate) {
          summary.credited += 1;
          summary.milliDays += result.milli;
          all.push({
            row: { leaveTypeId: type.id, kind: 'credit', effectiveOn } as never,
            line: {
              id: posted.id!,
              kind: 'credit',
              milliDays: result.milli,
              effectiveOn,
              expiresOn: null,
              sourceId: null,
            },
          });
        }
      }
    }
  }
  await s.audit({
    action: 'leave.accrual.run',
    entityType: AUDIT.ledger,
    entityId: s.actor.orgId,
    metadata: { from: input.from, to, credited: summary.credited },
  });
  return summary;
}
