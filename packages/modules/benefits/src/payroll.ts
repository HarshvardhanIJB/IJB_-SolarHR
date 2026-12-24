import { and, asc, eq, inArray, isNull } from '@solarhr/db/orm';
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
  type LockedPerson,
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
import { delegated, employmentChains, trustedSession } from './context';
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
  const chains = await employmentChains(t, ids);
  const employment = new Map(people.map((x) => [x.personId, x.employmentId]));

  const groups = new Map<string, DeductionRow[]>();
  for (const row of rows) {
    // A row of an employment that has ended for good is history, even after a rehire.
    if (!chains.get(row.employmentId)?.ids.has(employment.get(row.personId) ?? '')) continue;
    const key = `${row.personId}:${row.policyId}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const times = new Map<string, Map<string, MonthTime>>();
  const out: Due[] = [];
  for (const group of groups.values()) {
    const { personId, policyId, kind } = group[0]!;
    const terms = group.map(termsOf);
    const end = chains.get(group.at(-1)!.employmentId)?.endsOn ?? null;
    // The leaving month (or later) under a policy that writes off what was not taken: earlier
    // months are asked no more.
    const writeOff =
      end !== null &&
      monthStart(end) <= monthStart(run.periodTo) &&
      group.at(-1)!.leaverShortfall === 'write_off';
    const dropped = (month: string) => writeOff && month < monthStart(run.periodTo);
    const timeOf = async (month: string): Promise<MonthTime | null> => {
      if (terms.every((x) => x.unpaidLeave === 'deduct')) return null;
      let found = times.get(month);
      if (!found) {
        found = await monthTimes(s, run.legalEntityId, month, ids);
        times.set(month, found);
      }
      return found.get(personId) ?? null;
    };
    const rowFor = (month: string) =>
      [...group].reverse().find((r) => r.fromDate <= monthEnd(month)) ?? group[0]!;

    // What each billed month was billed, still owes and was last written.
    const past = new Map<string, { billed: bigint; owed: bigint; deductionId: string; at: Date }>();
    for (const row of ledger) {
      if (row.personId !== personId || row.policyId !== policyId) continue;
      const before = past.get(row.month);
      past.set(row.month, {
        billed: (before?.billed ?? 0n) + row.billedPaise,
        owed: (before?.owed ?? 0n) + row.billedPaise - row.amountPaise,
        deductionId: row.deductionId,
        at: before && before.at > row.createdAt ? before.at : row.createdAt,
      });
    }
    for (const [month, was] of past) {
      // A change approved since (dated back into a month already billed) is billed the difference.
      let more = 0n;
      if (month <= run.periodTo && group.some((r) => r.createdAt > was.at)) {
        const now = monthCharge(terms, month, end, await timeOf(month));
        if (now > was.billed) more = now - was.billed;
      }
      if (was.owed + more <= 0n || dropped(month)) continue;
      out.push({
        personId,
        policyId,
        deductionId: more > 0n ? rowFor(month).id : was.deductionId,
        kind,
        month,
        billed: more,
        owed: was.owed + more,
      });
    }

    for (const month of dueMonths(terms, run.periodTo, new Set(past.keys()))) {
      if (dropped(month)) continue;
      const amount = monthCharge(terms, month, end, await timeOf(month));
      out.push({
        personId,
        policyId,
        deductionId: rowFor(month).id,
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

/**
 * What the run said about ESI, kept only while a policy asks (one not offered to staff it covers): a
 * company with no such policy keeps nothing about it. A member of such a policy whose answer changed
 * is put to HR; cover is never ended here.
 */
async function recordEsi(
  s: ScopedSession,
  t: ScopedSession,
  event: RunMoveEvent,
  people: readonly LockedPerson[],
): Promise<void> {
  const asked = await t.tx
    .select({ id: benefitPolicies.id })
    .from(benefitPolicies)
    .where(and(eq(benefitPolicies.orgId, s.actor.orgId), eq(benefitPolicies.excludesEsi, true)));
  if (asked.length === 0) return;
  for (const person of people.filter((x) => x.mode === 'full' && !x.afterExit)) {
    const covered = person.lines.some((l) => l.code.startsWith('esi.') && BigInt(l.amount) > 0n);
    const [known] = await t.tx
      .select({ covered: benefitEsiCover.covered })
      .from(benefitEsiCover)
      .where(
        and(
          eq(benefitEsiCover.orgId, s.actor.orgId),
          eq(benefitEsiCover.personId, person.personId),
        ),
      );
    // Membership is read from the deduction rows: payroll may not read the members.
    const [member] = await t.tx
      .select({ id: benefitDeductions.id })
      .from(benefitDeductions)
      .where(
        and(
          eq(benefitDeductions.orgId, s.actor.orgId),
          eq(benefitDeductions.personId, person.personId),
          isNull(benefitDeductions.toDate),
          inArray(
            benefitDeductions.policyId,
            asked.map((x) => x.id),
          ),
        ),
      )
      .limit(1);
    const changed = member !== undefined && (known ? known.covered !== covered : covered);
    const set = {
      covered,
      asOf: event.periodTo,
      updatedAt: new Date(),
      ...(changed ? { changedOn: event.periodTo, decidedBy: null, decidedAt: null } : {}),
    };
    await t.tx
      .insert(benefitEsiCover)
      .values({ orgId: s.actor.orgId, personId: person.personId, ...set })
      .onConflictDoUpdate({ target: benefitEsiCover.personId, set });
  }
}

async function onLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  if (event.kind === 'off_cycle') return;
  const t = trustedSession(s);
  const people = await runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
    runId: event.runId,
  });

  if (event.kind === 'regular') await recordEsi(s, t, event, people);

  // Everyone the run computed, one-off rows included: the source is asked for them all.
  const computedPeople = people.filter((x) => x.mode !== 'release' && !x.afterExit);
  const groups = byKind(await dueFor(s, event, computedPeople));
  const byPerson = new Map(computedPeople.map((x) => [x.personId, x]));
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
      // Supplementary runs too: a final settlement previews the leaving month with every source, and
      // the run that pays it must deduct the same.
      if (run.kind === 'off_cycle') return out;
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
