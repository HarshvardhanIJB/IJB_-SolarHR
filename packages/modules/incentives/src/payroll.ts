import { and, desc, eq, inArray, isNotNull, isNull, lte, or, sql } from '@solarhr/db/orm';
import { incentiveCycles, incentiveLines, incentiveSchemes, salaryComponents } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  registerCarriedNamer,
  registerCarriedOwedCheck,
  registerPayrollInputSource,
  registerRunLockedHook,
  runPeopleLocked,
  type PayrollInputItem,
  type RunMoveEvent,
} from '@solarhr/module-payroll-run';
import { PAYROLL_SOURCE_KEY, PAYROLL_SOURCE_LABEL, RECOVERY_TYPE } from './constants';
import { delegated, trustedSession } from './context';
import { settleCycleIfComplete } from './cycles';
import { fromJson, type SchemeTerms } from './pure';

/*
 * Payout (INC-04). An approved cycle's lines reach payroll as earnings through the run's input-source
 * seam, never as a payment outside it: tax is payroll's job. A regular run takes the lines of cycles
 * that go "with the next regular run"; a supplementary or off-cycle run takes those marked off-cycle.
 * Whether an incentive counts toward PF, ESI or bonus wages is decided by the pay component it is
 * paid under (its category and flags), never by anything here. When a run is locked, the lines it
 * took are marked paid, to the paisa (the run is refused if the amounts differ), a cycle with every
 * line paid becomes paid, and each person's statement is queued.
 */

let registered = false;

const itemCode = (lineId: string): string => `l${lineId.replace(/-/g, '')}`;
const CODE_RE = /^(?:(carried)\.)?(?:[a-z_]+\.)?src\.incentives\.l([0-9a-f]{32})$/;

/** The line id a locked payroll line is for (and whether it is a shortfall the engine carried), or null for any other line. */
export function parseIncentiveLine(code: string): { id: string; carried: boolean } | null {
  const m = CODE_RE.exec(code);
  if (!m) return null;
  const h = m[2]!;
  return {
    id: `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`,
    carried: m[1] === 'carried',
  };
}

async function componentsOf(
  s: ScopedSession,
  codes: readonly string[],
): Promise<Map<string, { category: string; taxable: boolean }>> {
  const out = new Map<string, { category: string; taxable: boolean }>();
  if (codes.length === 0) return out;
  const rows = await s.tx
    .select()
    .from(salaryComponents)
    .where(
      and(
        eq(salaryComponents.orgId, s.actor.orgId),
        inArray(salaryComponents.code, [...codes]),
        eq(salaryComponents.active, true),
      ),
    )
    .orderBy(desc(salaryComponents.revision));
  for (const r of rows)
    if (!out.has(r.code)) out.set(r.code, { category: r.category, taxable: r.taxable });
  return out;
}

export interface TakenLine {
  /** Paise the run took (or, for a carried line, took this time). */
  amount: bigint;
  /** A shortfall of a clawback the engine carried from an earlier run and took now. */
  carried: boolean;
  /** The person's pay is held in this run. */
  held: boolean;
}

/**
 * Writes down what a locked run took, to the paisa. The cycles are locked first, in one order, so a
 * send-back or a recompute of the same cycle waits for this and then sees the lines paid (the database
 * refuses to reopen a cycle with a line taken, or to remove a paid line). An earning must be taken in
 * full; a clawback may be taken in part: the engine carries the rest and takes it in later runs, which
 * come here as carried lines until the clawback is recovered to the paisa.
 */
export async function recordRunTaken(
  s: ScopedSession,
  input: {
    runId: string;
    payDate: string;
    taken: ReadonlyMap<string, TakenLine>;
    released: readonly { personId: string; runId: string }[];
  },
): Promise<void> {
  const t = trustedSession(s);
  const ids = [...input.taken.keys()];
  if (ids.length > 0) {
    const found = await t.tx
      .select({ id: incentiveLines.id, cycleId: incentiveLines.cycleId })
      .from(incentiveLines)
      .where(and(eq(incentiveLines.orgId, t.actor.orgId), inArray(incentiveLines.id, ids)));
    if (found.length !== ids.length) throw new ConflictError('errors.incentives.runMismatch');
    const cycleIds = [...new Set(found.map((f) => f.cycleId))].sort();
    await t.tx
      .select({ id: incentiveCycles.id })
      .from(incentiveCycles)
      .where(inArray(incentiveCycles.id, cycleIds))
      .orderBy(incentiveCycles.id)
      .for('update');
    const rows = await t.tx
      .select({ line: incentiveLines, cycle: incentiveCycles })
      .from(incentiveLines)
      .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
      .where(inArray(incentiveLines.id, ids))
      .orderBy(incentiveLines.id)
      .for('update', { of: incentiveLines });
    const touched = new Set<string>();
    for (const { line, cycle } of rows) {
      const taken = input.taken.get(line.id)!;
      if (line.claimedRef !== null || line.releaseApprovedBy !== null)
        throw new ConflictError('errors.incentives.runMismatch');
      if (taken.carried) {
        // A shortfall of a clawback an earlier run took in part.
        const recovered = line.recoveredPaise + taken.amount;
        if (line.kind !== 'clawback' || line.paidRunId === null || recovered > line.amountPaise)
          throw new ConflictError('errors.incentives.runMismatch');
        await t.tx
          .update(incentiveLines)
          .set({ recoveredPaise: recovered })
          .where(eq(incentiveLines.id, line.id));
        continue;
      }
      const open = line.kind === 'clawback' ? ['approved', 'paid'] : ['approved'];
      if (line.paidRunId !== null || !open.includes(cycle.status))
        throw new ConflictError('errors.incentives.runMismatch');
      if (
        line.kind === 'clawback'
          ? taken.amount > line.amountPaise
          : taken.amount !== line.amountPaise
      )
        throw new ConflictError('errors.incentives.runMismatch');
      await t.tx
        .update(incentiveLines)
        .set({
          paidRunId: input.runId,
          paidOn: input.payDate,
          held: taken.held,
          ...(line.kind === 'clawback' ? { recoveredPaise: taken.amount } : {}),
        })
        .where(eq(incentiveLines.id, line.id));
      touched.add(cycle.id);
    }
    for (const cycleId of touched) await settleCycleIfComplete(s, cycleId, input.payDate);
  }
  // Pay held in an earlier run is released by this one: those lines are no longer held.
  for (const r of input.released)
    await t.tx
      .update(incentiveLines)
      .set({ held: false })
      .where(
        and(
          eq(incentiveLines.orgId, t.actor.orgId),
          eq(incentiveLines.personId, r.personId),
          eq(incentiveLines.paidRunId, r.runId),
          eq(incentiveLines.held, true),
        ),
      );
}

async function onLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  const people = await runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
    runId: event.runId,
  });
  const taken = new Map<string, TakenLine>();
  const released: { personId: string; runId: string }[] = [];
  for (const person of people) {
    if (person.releasedFrom)
      released.push({ personId: person.personId, runId: person.releasedFrom.runId });
    for (const line of person.lines) {
      const parsed = parseIncentiveLine(line.code);
      if (!parsed) continue;
      const had = taken.get(parsed.id);
      taken.set(parsed.id, {
        amount: (had?.amount ?? 0n) + BigInt(line.amount),
        carried: parsed.carried,
        held: person.state === 'held',
      });
    }
  }
  await recordRunTaken(s, { runId: event.runId, payDate: event.payDate, taken, released });
}

export function registerIncentivePayrollSource(): void {
  if (registered) return;
  registered = true;
  registerPayrollInputSource({
    key: PAYROLL_SOURCE_KEY,
    label: PAYROLL_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (people.length === 0) return out;
      const t = trustedSession(s);
      const exited = new Set(people.filter((x) => x.afterExit).map((x) => x.personId));
      const route = run.kind === 'regular' ? 'next_regular' : 'off_cycle';
      const rows = await t.tx
        .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
        .from(incentiveLines)
        .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
        .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
        .where(
          and(
            eq(incentiveLines.orgId, t.actor.orgId),
            // An earning goes while its cycle is approved; a clawback goes until it is taken, even once the cycle is paid.
            or(
              eq(incentiveCycles.status, 'approved'),
              and(eq(incentiveLines.kind, 'clawback'), eq(incentiveCycles.status, 'paid')),
            ),
            eq(incentiveCycles.route, route),
            run.kind === 'regular' ? lte(incentiveCycles.periodTo, run.periodTo) : undefined,
            isNull(incentiveLines.paidRunId),
            isNull(incentiveLines.claimedRef),
            isNull(incentiveLines.releaseApprovedBy),
            sql`${incentiveLines.amountPaise} > 0`,
            inArray(
              incentiveLines.personId,
              people.map((x) => x.personId),
            ),
            or(
              isNull(incentiveLines.legalEntityId),
              eq(incentiveLines.legalEntityId, run.legalEntityId),
            ),
          ),
        )
        .orderBy(incentiveLines.personId, incentiveLines.id);
      const components = await componentsOf(t, [
        ...new Set(
          rows
            .filter((r) => r.line.kind !== 'clawback')
            .map((r) => fromJson<SchemeTerms>(r.cycle.terms).payComponent),
        ),
      ]);
      for (const { line, cycle, schemeName } of rows) {
        const items = out.get(line.personId) ?? [];
        if (line.kind === 'clawback') {
          // Nothing is recovered from a person after they left: that is the settlement's.
          if (exited.has(line.personId)) continue;
          items.push({
            code: itemCode(line.id),
            label: `Incentive taken back: ${schemeName} (${cycle.serial})`,
            kind: 'recovery',
            amount: line.amountPaise,
            recoveryType: RECOVERY_TYPE,
          });
        } else {
          const component = components.get(fromJson<SchemeTerms>(cycle.terms).payComponent);
          if (!component) throw new ConflictError('errors.incentives.noComponent');
          items.push({
            code: itemCode(line.id),
            label:
              line.kind === 'adjustment'
                ? `Incentive adjustment: ${schemeName} (${cycle.serial})`
                : `Incentive: ${schemeName} (${cycle.serial})`,
            kind: 'earning',
            amount: line.amountPaise,
            category: component.category,
            taxable: component.taxable,
          });
        }
        out.set(line.personId, items);
      }
      return out;
    },
  });
  registerRunLockedHook(onLocked);
  // What the engine carries of a clawback (net pay or the deduction cap would not bear it) is taken again
  // in later runs by the engine itself: it is named after its cycle, and no longer taken once a settlement
  // took the clawback over.
  const idsOf = (codes: readonly string[]) =>
    new Map(
      codes.flatMap((code) => {
        const parsed = parseIncentiveLine(`carried.${code}`);
        return parsed ? [[parsed.id, code] as const] : [];
      }),
    );
  registerCarriedNamer(async (s, codes) => {
    const byLine = idsOf(codes);
    if (byLine.size === 0) return new Map<string, string>();
    const rows = await s.tx
      .select({ line: incentiveLines, cycle: incentiveCycles, schemeName: incentiveSchemes.name })
      .from(incentiveLines)
      .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
      .innerJoin(incentiveSchemes, eq(incentiveSchemes.id, incentiveCycles.schemeId))
      .where(inArray(incentiveLines.id, [...byLine.keys()]));
    return new Map(
      rows.map(({ line, cycle, schemeName }) => [
        byLine.get(line.id)!,
        `Incentive taken back: ${schemeName} (${cycle.serial})`,
      ]),
    );
  });
  registerCarriedOwedCheck(async (s, codes) => {
    const byLine = idsOf(codes);
    if (byLine.size === 0) return new Set<string>();
    const rows = await s.tx
      .select({ id: incentiveLines.id })
      .from(incentiveLines)
      .where(
        and(
          eq(incentiveLines.orgId, s.actor.orgId),
          inArray(incentiveLines.id, [...byLine.keys()]),
          isNotNull(incentiveLines.claimedRef),
        ),
      );
    return new Set(rows.map((r) => byLine.get(r.id)!));
  });
}
