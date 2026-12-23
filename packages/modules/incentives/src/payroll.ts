import { and, desc, eq, inArray, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  incentiveCycles,
  incentiveLines,
  incentiveSchemes,
  incentiveStatements,
  salaryComponents,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  registerPayrollInputSource,
  registerRunLockedHook,
  runPeopleLocked,
  type PayrollInputItem,
  type RunMoveEvent,
} from '@solarhr/module-payroll-run';
import { AUDIT, PAYROLL_SOURCE_KEY, PAYROLL_SOURCE_LABEL, RECOVERY_TYPE } from './constants';
import { delegated, trustedSession } from './context';
import { writeEvent } from './cycles';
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
const CODE_RE = /(?:^|\.)src\.incentives\.l([0-9a-f]{32})$/;

/** The line id a locked payroll line is for, or null for any other line. */
export function parseIncentiveLine(code: string): string | null {
  const m = CODE_RE.exec(code);
  if (!m) return null;
  const h = m[1]!;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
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

async function onLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  const t = trustedSession(s);
  const people = await runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
    runId: event.runId,
  });
  const taken = new Map<string, bigint>();
  for (const person of people)
    for (const line of person.lines) {
      const id = parseIncentiveLine(line.code);
      if (id) taken.set(id, (taken.get(id) ?? 0n) + BigInt(line.amount));
    }
  if (taken.size === 0) return;
  const rows = await t.tx
    .select({ line: incentiveLines, cycle: incentiveCycles })
    .from(incentiveLines)
    .innerJoin(incentiveCycles, eq(incentiveCycles.id, incentiveLines.cycleId))
    .where(
      and(eq(incentiveLines.orgId, t.actor.orgId), inArray(incentiveLines.id, [...taken.keys()])),
    )
    .orderBy(incentiveLines.id)
    .for('update', { of: incentiveLines });
  const touched = new Set<string>();
  for (const { line, cycle } of rows) {
    if (line.paidRunId !== null || cycle.status !== 'approved')
      throw new ConflictError('errors.incentives.runMismatch');
    const amount = taken.get(line.id)!;
    if (line.kind !== 'clawback' && amount !== line.amountPaise)
      throw new ConflictError('errors.incentives.runMismatch');
    await t.tx
      .update(incentiveLines)
      .set({ paidRunId: event.runId, paidOn: event.payDate })
      .where(eq(incentiveLines.id, line.id));
    touched.add(cycle.id);
  }
  if (rows.length !== taken.size) throw new ConflictError('errors.incentives.runMismatch');
  for (const cycleId of touched) {
    const [open] = await t.tx
      .select({ id: incentiveLines.id })
      .from(incentiveLines)
      .where(
        and(
          eq(incentiveLines.cycleId, cycleId),
          isNull(incentiveLines.paidRunId),
          sql`${incentiveLines.amountPaise} > 0`,
        ),
      )
      .limit(1);
    if (open) continue;
    await t.tx
      .update(incentiveCycles)
      .set({ status: 'paid', paidOn: event.payDate })
      .where(eq(incentiveCycles.id, cycleId));
    const payees = await t.tx
      .selectDistinct({ personId: incentiveLines.personId })
      .from(incentiveLines)
      .where(
        and(
          eq(incentiveLines.cycleId, cycleId),
          inArray(incentiveLines.kind, ['earning', 'adjustment']),
          sql`${incentiveLines.amountPaise} > 0`,
        ),
      );
    if (payees.length > 0)
      await t.tx
        .insert(incentiveStatements)
        .values(payees.map((x) => ({ orgId: t.actor.orgId, cycleId, personId: x.personId })))
        .onConflictDoNothing();
    await writeEvent(s, cycleId, 'paid', { from: 'approved', to: 'paid', note: event.runId });
    await s.audit({
      action: 'incentives.cycle.paid',
      entityType: AUDIT.cycle,
      entityId: cycleId,
      before: { status: 'approved' },
      after: { status: 'paid', runId: event.runId },
    });
  }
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
            eq(incentiveCycles.status, 'approved'),
            eq(incentiveCycles.route, route),
            run.kind === 'regular' ? lte(incentiveCycles.periodTo, run.periodTo) : undefined,
            isNull(incentiveLines.paidRunId),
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
        ...new Set(rows.map((r) => fromJson<SchemeTerms>(r.cycle.terms).payComponent)),
      ]);
      for (const { line, cycle, schemeName } of rows) {
        const items = out.get(line.personId) ?? [];
        if (line.kind === 'clawback') {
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
}
