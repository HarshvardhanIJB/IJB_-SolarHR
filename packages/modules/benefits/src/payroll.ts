import { and, asc, eq, inArray } from '@solarhr/db/orm';
import { benefitDeductions, benefitEsiCover, benefitPremiumRecoveries } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  registerCarriedNamer,
  registerPayrollInputSource,
  registerRunLockedHook,
  runPeopleLocked,
  type PayrollInputItem,
  type PayrollSourcePerson,
  type RunMoveEvent,
} from '@solarhr/module-payroll-run';
import { payableDays, periodsFor } from '@solarhr/module-period-close';
import {
  DEDUCTION_TYPE,
  PAYROLL_SOURCE_KEY,
  PAYROLL_SOURCE_LABEL,
  type BenefitKind,
  type ExitCoverRule,
  type PartMonth,
  type UnpaidLeaveRule,
} from './constants';
import { delegated, employmentEnds, trustedSession } from './context';
import {
  dueMonths,
  monthCharge,
  monthEnd,
  monthStart,
  parsePremiumLine,
  premiumCode,
  type DeductionTerms,
  type MonthTime,
} from './pure';

/*
 * The employee's share reaches payroll (BEN-03) as an input the run module passes in, like a loan
 * instalment: for each regular run, every month of cover up to the pay month that no locked run has
 * taken is a deduction line. The amount comes from the deduction rows approval wrote (amounts, dates
 * and the policy's rules; never a dependant or a claim). What net pay or the deduction cap cannot take
 * is carried forward by the engine's own rule. When a run is locked the months it took are written
 * down, so no month is taken twice.
 */

const KIND_WORDS: Record<BenefitKind, string> = {
  health: 'Health insurance',
  accident: 'Accident insurance',
  term: 'Term life insurance',
};
const MONTH_WORDS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const premiumLabel = (kind: BenefitKind, month: string) =>
  `${KIND_WORDS[kind]} premium, ${MONTH_WORDS[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

type DeductionRow = typeof benefitDeductions.$inferSelect;

const termsOf = (row: DeductionRow): DeductionTerms => ({
  annualEmployeePaise: row.annualEmployeePaise,
  period: { from: row.periodFrom, to: row.periodTo },
  fromDate: row.fromDate,
  toDate: row.toDate,
  partMonth: row.partMonth as PartMonth,
  unpaidLeave: row.unpaidLeave as UnpaidLeaveRule,
  exitCover: row.exitCover as ExitCoverRule,
});

interface Due {
  personId: string;
  policyId: string;
  deductionId: string;
  kind: BenefitKind;
  month: string;
  amount: bigint;
}

interface RunDates {
  legalEntityId: string;
  periodTo: string;
}

/** Days employed and without pay of people in a month, from its closed attendance period. */
async function monthTimes(
  s: ScopedSession,
  legalEntityId: string,
  month: string,
  personIds: string[],
): Promise<Map<string, MonthTime>> {
  const reader = delegated(s, ['period.period.read', 'period.snapshot.read']);
  const rows = await periodsFor(reader, {
    legalEntityId,
    from: monthStart(month),
    to: monthEnd(month),
  });
  // The period whose last day falls in the month, as the run reads its loss of pay.
  const period = rows.find((r) => r.toDate >= monthStart(month) && r.toDate <= monthEnd(month));
  if (!period || period.status !== 'closed') return new Map();
  const payable = await payableDays(reader, { periodId: period.id, personIds });
  return new Map(
    payable.people.map((person) => [
      person.personId,
      { daysEmployedMilli: person.milli.daysEmployed, lopMilli: person.milli.lop },
    ]),
  );
}

/** Every month each of the run's people still owes, a month at nothing included. */
async function dueFor(
  s: ScopedSession,
  run: RunDates,
  people: readonly PayrollSourcePerson[],
): Promise<Due[]> {
  if (people.length === 0) return [];
  const t = trustedSession(s);
  const ids = people.map((x) => x.personId);
  const rows = await t.tx
    .select()
    .from(benefitDeductions)
    .where(
      and(eq(benefitDeductions.orgId, s.actor.orgId), inArray(benefitDeductions.personId, ids)),
    )
    .orderBy(
      asc(benefitDeductions.personId),
      asc(benefitDeductions.policyId),
      asc(benefitDeductions.fromDate),
      asc(benefitDeductions.createdAt),
    );
  if (rows.length === 0) return [];
  const taken = await t.tx
    .select()
    .from(benefitPremiumRecoveries)
    .where(
      and(
        eq(benefitPremiumRecoveries.orgId, s.actor.orgId),
        inArray(benefitPremiumRecoveries.personId, ids),
      ),
    );
  const ends = await employmentEnds(t, ids);
  const employment = new Map(people.map((x) => [x.personId, x.employmentId]));

  const groups = new Map<string, DeductionRow[]>();
  for (const row of rows) {
    if (employment.get(row.personId) !== row.employmentId) continue;
    const key = `${row.personId}:${row.policyId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const times = new Map<string, Map<string, MonthTime>>();
  const out: Due[] = [];
  for (const group of groups.values()) {
    const { personId, policyId } = group[0]!;
    const recovered = new Set(
      taken.filter((r) => r.personId === personId && r.policyId === policyId).map((r) => r.month),
    );
    const terms = group.map(termsOf);
    for (const month of dueMonths(terms, run.periodTo, recovered)) {
      let time: MonthTime | null = null;
      if (terms.some((x) => x.unpaidLeave !== 'deduct')) {
        let found = times.get(month);
        if (!found) {
          found = await monthTimes(s, run.legalEntityId, month, ids);
          times.set(month, found);
        }
        time = found.get(personId) ?? null;
      }
      const latest = [...group].reverse().find((r) => r.fromDate <= monthEnd(month)) ?? group[0]!;
      out.push({
        personId,
        policyId,
        deductionId: latest.id,
        kind: latest.kind,
        month,
        amount: monthCharge(terms, month, ends.get(personId) ?? null, time),
      });
    }
  }
  return out;
}

async function onLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  if (event.kind !== 'regular') return;
  const t = trustedSession(s);
  const people = await runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
    runId: event.runId,
  });

  // Whether each person had ESI contributions, for policies not offered to staff it covers.
  for (const person of people.filter((x) => x.mode === 'full' && !x.afterExit)) {
    const covered = person.lines.some((l) => l.code.startsWith('esi.') && BigInt(l.amount) > 0n);
    await t.tx
      .insert(benefitEsiCover)
      .values({ orgId: s.actor.orgId, personId: person.personId, covered, asOf: event.periodTo })
      .onConflictDoUpdate({
        target: benefitEsiCover.personId,
        set: { covered, asOf: event.periodTo, updatedAt: new Date() },
      });
  }

  const full = people.filter((x) => x.mode === 'full' && !x.afterExit);
  const due = await dueFor(s, event, full);
  const byPerson = new Map(full.map((x) => [x.personId, x]));
  const wanted = new Set(due.map((d) => `${d.personId}:${premiumCode(d.policyId, d.month)}`));
  // A month the run deducts that is no longer owed (taken by another run since): compute again.
  for (const person of people)
    for (const line of person.lines) {
      const parsed = parsePremiumLine(line.code);
      if (!parsed || parsed.part !== 'month' || BigInt(line.amount) <= 0n) continue;
      if (!wanted.has(`${person.personId}:${premiumCode(parsed.policyId, parsed.month)}`))
        throw new ConflictError('errors.benefits.runMismatch');
    }

  for (const entry of due) {
    const person = byPerson.get(entry.personId);
    if (!person) continue;
    const code = premiumCode(entry.policyId, entry.month);
    const line = person.lines.find((l) => l.code === `deduction.src.${PAYROLL_SOURCE_KEY}.${code}`);
    const carried = person.carryForwards.find(
      (c) => c.code === `src.${PAYROLL_SOURCE_KEY}.${code}`,
    );
    // Asked for after the run was computed: the next run takes it.
    if (entry.amount > 0n && !line && !carried) continue;
    await t.tx.insert(benefitPremiumRecoveries).values({
      orgId: s.actor.orgId,
      deductionId: entry.deductionId,
      personId: entry.personId,
      policyId: entry.policyId,
      month: entry.month,
      runId: event.runId,
      // What the month was billed: what was taken plus what the engine carries forward.
      amountPaise: BigInt(line?.amount ?? '0') + BigInt(carried?.amount ?? '0'),
    });
  }
}

let registered = false;

export function registerBenefitPayrollSource(): void {
  if (registered) return;
  registered = true;
  registerPayrollInputSource({
    key: PAYROLL_SOURCE_KEY,
    label: PAYROLL_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind !== 'regular') return out;
      const due = await dueFor(
        s,
        run,
        people.filter((x) => !x.afterExit),
      );
      for (const entry of due) {
        if (entry.amount <= 0n) continue;
        const items = out.get(entry.personId) ?? [];
        items.push({
          code: premiumCode(entry.policyId, entry.month),
          label: premiumLabel(entry.kind, entry.month),
          kind: 'deduction',
          amount: entry.amount,
          recoveryType: DEDUCTION_TYPE,
        });
        out.set(entry.personId, items);
      }
      return out;
    },
  });
  registerRunLockedHook(onLocked);
  // A shortfall taken in a later run keeps its words on the sheet and the payslip.
  registerCarriedNamer(async (s, codes) => {
    const out = new Map<string, string>();
    for (const code of codes) {
      const parsed = parsePremiumLine(`carried.${code}`);
      if (!parsed) continue;
      const [row] = await s.tx
        .select({ kind: benefitDeductions.kind })
        .from(benefitDeductions)
        .where(
          and(
            eq(benefitDeductions.orgId, s.actor.orgId),
            eq(benefitDeductions.policyId, parsed.policyId),
          ),
        )
        .limit(1);
      if (row) out.set(code, premiumLabel(row.kind, parsed.month));
    }
    return out;
  });
}
