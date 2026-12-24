import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  benefitDeductions,
  benefitEsiCover,
  benefitPolicies,
  benefitPremiumRecoveries,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  registerCarriedOwedCheck,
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
  allocate,
  dueMonths,
  monthCharge,
  monthEnd,
  monthStart,
  parsePremiumLine,
  type DeductionTerms,
  type MonthTime,
} from './pure';

/*
 * The employee's share reaches payroll (BEN-03) as an input the run module passes in, like a loan
 * instalment: for each regular run, one deduction line per kind of insurance, holding every month of
 * cover up to the pay month not yet billed and whatever an earlier run billed and could not take. The
 * amount comes from the deduction rows approval wrote (amounts, dates and the policy's rules; never a
 * dependant or a claim). When a run is locked, what it billed and took is written down.
 *
 * What net pay or the deduction cap cannot take is carried by this module, not by the engine: the line
 * code is the same every month (one ledger per kind), and the engine refuses two carried lines of one
 * code, so the run is told its own carry-forward of these codes is not owed.
 */

const KIND_WORDS: Record<BenefitKind, string> = {
  health: 'Health insurance premium',
  accident: 'Accident insurance premium',
  term: 'Term life insurance premium',
};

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
  /** What this run bills the month for the first time (nothing when it was billed before). */
  billed: bigint;
  /** What this run asks of it. */
  owed: bigint;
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

/** Every month each of the run's people still owes or has to be billed, a month at nothing included. */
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
  const ledger = await t.tx
    .select()
    .from(benefitPremiumRecoveries)
    .where(
      and(
        eq(benefitPremiumRecoveries.orgId, s.actor.orgId),
        inArray(benefitPremiumRecoveries.personId, ids),
      ),
    )
    .orderBy(asc(benefitPremiumRecoveries.month), asc(benefitPremiumRecoveries.createdAt));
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
    const { personId, policyId, kind } = group[0]!;
    // What each billed month still owes.
    const open = new Map<string, { owed: bigint; deductionId: string }>();
    for (const row of ledger) {
      if (row.personId !== personId || row.policyId !== policyId) continue;
      const before = open.get(row.month)?.owed ?? 0n;
      open.set(row.month, {
        owed: before + row.billedPaise - row.amountPaise,
        deductionId: row.deductionId,
      });
    }
    for (const [month, { owed, deductionId }] of open)
      if (owed > 0n) out.push({ personId, policyId, deductionId, kind, month, billed: 0n, owed });

    const terms = group.map(termsOf);
    for (const month of dueMonths(terms, run.periodTo, new Set(open.keys()))) {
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
      const amount = monthCharge(terms, month, ends.get(personId) ?? null, time);
      out.push({
        personId,
        policyId,
        deductionId: latest.id,
        kind,
        month,
        billed: amount,
        owed: amount,
      });
    }
  }
  return out.sort(
    (a, b) =>
      a.personId.localeCompare(b.personId) ||
      a.month.localeCompare(b.month) ||
      a.policyId.localeCompare(b.policyId),
  );
}

/** The run's deductions of one person: one total per kind, with the months behind it. */
function byKind(due: readonly Due[]) {
  const out = new Map<string, { personId: string; kind: BenefitKind; entries: Due[] }>();
  for (const entry of due) {
    const key = `${entry.personId}:${entry.kind}`;
    const group = out.get(key) ?? { personId: entry.personId, kind: entry.kind, entries: [] };
    group.entries.push(entry);
    out.set(key, group);
  }
  return out;
}

const total = (entries: readonly Due[]) => entries.reduce((sum, e) => sum + e.owed, 0n);

async function onLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  if (event.kind !== 'regular') return;
  const t = trustedSession(s);
  const people = await runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
    runId: event.runId,
  });

  // Whether each person had ESI contributions, recorded only while a policy asks (one not offered to
  // staff it covers): a company with no such policy keeps nothing about it.
  const [asks] = await t.tx
    .select({ id: benefitPolicies.id })
    .from(benefitPolicies)
    .where(and(eq(benefitPolicies.orgId, s.actor.orgId), eq(benefitPolicies.excludesEsi, true)))
    .limit(1);
  for (const person of asks ? people.filter((x) => x.mode === 'full' && !x.afterExit) : []) {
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
  const groups = byKind(await dueFor(s, event, full));
  const byPerson = new Map(full.map((x) => [x.personId, x]));
  // A deduction the run holds that is no longer owed (taken by another run since): compute again.
  for (const person of people)
    for (const line of person.lines) {
      const kind = parsePremiumLine(line.code);
      if (kind && BigInt(line.amount) > 0n && !groups.has(`${person.personId}:${kind}`))
        throw new ConflictError('errors.benefits.runMismatch');
    }

  for (const { personId, kind, entries } of groups.values()) {
    const person = byPerson.get(personId);
    if (!person) continue;
    const code = `src.${PAYROLL_SOURCE_KEY}.${kind}`;
    const line = person.lines.find((l) => l.code === `deduction.${code}`);
    const carried = person.carryForwards.find((c) => c.code === code);
    const asked = total(entries);
    // Approved after the run was computed: none of it was asked, so the next run takes it all.
    const computed = line !== undefined || carried !== undefined;
    if (computed && BigInt(line?.amount ?? '0') + BigInt(carried?.amount ?? '0') !== asked)
      throw new ConflictError('errors.benefits.runMismatch');
    if (!computed && asked > 0n) continue;
    for (const { entry, taken } of allocate(entries, BigInt(line?.amount ?? '0'))) {
      if (entry.billed === 0n && taken === 0n && entry.owed > 0n) continue;
      await t.tx.insert(benefitPremiumRecoveries).values({
        orgId: s.actor.orgId,
        deductionId: entry.deductionId,
        personId,
        policyId: entry.policyId,
        month: entry.month,
        runId: event.runId,
        billedPaise: entry.billed,
        amountPaise: taken,
      });
    }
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
      for (const { personId, kind, entries } of byKind(due).values()) {
        const amount = total(entries);
        if (amount <= 0n) continue;
        const items = out.get(personId) ?? [];
        items.push({
          code: kind,
          label: KIND_WORDS[kind],
          kind: 'deduction',
          amount,
          recoveryType: DEDUCTION_TYPE,
        });
        out.set(personId, items);
      }
      return out;
    },
  });
  registerRunLockedHook(onLocked);
  // The engine's own carry-forward of a premium is never taken: this module asks for it again.
  registerCarriedOwedCheck(
    async (_s, codes) =>
      new Set(codes.filter((code) => code.startsWith(`src.${PAYROLL_SOURCE_KEY}.`))),
  );
}
