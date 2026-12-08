import { and, eq, gte, inArray, lte } from '@solarhr/db/orm';
import { bonusRunPeople, bonusRuns, settlements, type SettlementRow } from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  registerPayrollInputSource,
  registerRunLockedHook,
  registerRunPaidHook,
  runPeopleLocked,
  type PayrollInputItem,
} from '@solarhr/module-payroll-run';
import type { BonusOutcome, SettlementResult } from '@solarhr/payroll';
import {
  AUDIT,
  BONUS_SOURCE,
  BONUS_SOURCE_LABEL,
  SEAL,
  SETTLEMENT_SOURCE,
  SETTLEMENT_SOURCE_LABEL,
} from './constants';
import { delegated, trustedSession, unsealJson } from './context';
import { itemWords } from './pure';
import { digestOf, moveSettlement, resultOf } from './settlements';

/*
 * Paying through payroll (PAY-13, PAY-14). An approved settlement that is not held is carried by
 * the payroll run of its leaving month (regular, or supplementary when the leaver was left out of
 * the regular run): the source gives its items (encashment, notice, gratuity, bonus, ex-gratia,
 * recoveries); the run computes the final month with them, so the payslip, register, bank file,
 * journal and statutory filings follow from the run as for everyone else. Before the run can lock,
 * the leaver's figures in it must equal the approved figures (else the lock is refused and the
 * settlement must be recomputed and approved again); a settlement still in progress for someone
 * the run pays in full also refuses the lock (hold or exclude the person, or approve it first).
 * When the run is paid, the settlement is paid. A bonus run is paid the same way with the regular
 * run of its pay month.
 */

const sealedResult = (t: ScopedSession, row: SettlementRow) => resultOf(t, row);

/** Approved, not held settlements of a run's entity whose last working day falls in the run's period. */
async function carried(
  t: ScopedSession,
  run: { legalEntityId: string; periodFrom: string; periodTo: string },
  personIds?: readonly string[],
  statuses: readonly string[] = ['approved'],
): Promise<SettlementRow[]> {
  if (personIds && personIds.length === 0) return [];
  return t.tx
    .select()
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, t.actor.orgId),
        eq(settlements.legalEntityId, run.legalEntityId),
        inArray(settlements.status, [...statuses]),
        gte(settlements.lastWorkingDay, run.periodFrom),
        lte(settlements.lastWorkingDay, run.periodTo),
        ...(personIds ? [inArray(settlements.personId, [...personIds])] : []),
      ),
    );
}

let registered = false;

export function registerSettlementPayroll(): void {
  if (registered) return;
  registered = true;

  registerPayrollInputSource({
    key: SETTLEMENT_SOURCE,
    label: SETTLEMENT_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind === 'off_cycle') return out;
      const t = trustedSession(s);
      const rows = await carried(
        t,
        run,
        people.map((p) => p.personId),
      );
      for (const row of rows) {
        if (row.onHold) continue;
        const result = await sealedResult(t, row);
        if (!result) continue;
        out.set(
          row.personId,
          result.items.map((i) => ({
            code: i.code,
            label: itemWords(i),
            kind: i.kind === 'earning' ? 'earning' : 'recovery',
            amount: i.amount,
            ...(i.kind === 'earning'
              ? { category: i.category ?? 'other_allowances', taxable: i.taxable ?? true }
              : { recoveryType: i.recoveryType ?? 'other' }),
          })),
        );
      }
      return out;
    },
  });

  registerPayrollInputSource({
    key: BONUS_SOURCE,
    label: BONUS_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind !== 'regular' || people.length === 0) return out;
      const t = trustedSession(s);
      const rows = await t.tx
        .select({ person: bonusRunPeople, bonus: bonusRuns })
        .from(bonusRunPeople)
        .innerJoin(bonusRuns, eq(bonusRuns.id, bonusRunPeople.runId))
        .where(
          and(
            eq(bonusRuns.orgId, t.actor.orgId),
            eq(bonusRuns.legalEntityId, run.legalEntityId),
            eq(bonusRuns.payMonth, run.periodFrom),
            eq(bonusRuns.status, 'approved'),
            eq(bonusRunPeople.settledElsewhere, false),
            inArray(
              bonusRunPeople.personId,
              people.map((p) => p.personId),
            ),
          ),
        );
      for (const { person, bonus } of rows) {
        if (!person.resultEnc || person.outcome === 'excluded') continue;
        const outcome = await unsealJson<BonusOutcome & { exGratiaCategory: string }>(
          t,
          SEAL.bonusPerson,
          person.resultEnc,
        );
        const items: PayrollInputItem[] = [];
        const year = `${bonus.yearFrom.slice(0, 4)}-${bonus.yearTo.slice(2, 4)}`;
        if (outcome.bonus > 0n)
          items.push({
            code: 'bonus',
            label: `Statutory bonus ${year} at ${outcome.rateApplied}%`,
            kind: 'earning',
            amount: outcome.bonus,
            category: 'statutory_bonus',
            taxable: true,
          });
        if (outcome.exGratia > 0n)
          items.push({
            code: 'ex_gratia',
            label: `Ex-gratia ${year} (company policy)`,
            kind: 'earning',
            amount: outcome.exGratia,
            category: outcome.exGratiaCategory || 'other_excluded',
            taxable: true,
          });
        if (items.length > 0) out.set(person.personId, items);
      }
      return out;
    },
  });

  registerRunLockedHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    const t = trustedSession(s);
    const runPeople = await runPeopleLocked(
      delegated(s, ['payroll.run.read', 'payroll.result.read']),
      { runId: event.runId },
    );
    const full = runPeople.filter((p) => p.mode === 'full');
    const byPerson = new Map(full.map((p) => [p.personId, p]));
    // A settlement still in progress for someone the run pays in full: not yet.
    const open = await carried(
      t,
      event,
      full.filter((p) => p.state === 'included').map((p) => p.personId),
      ['draft', 'verifying', 'verified'],
    );
    if (open.length > 0) throw new ConflictError('errors.settlements.openForRun');
    for (const row of await carried(t, event, [...byPerson.keys()])) {
      if (row.onHold) continue;
      const result: SettlementResult | null = await sealedResult(t, row);
      const person = byPerson.get(row.personId)!;
      if (!result || digestOf(t.actor.orgId, result) !== row.approvedDigest)
        throw new ConflictError('errors.settlements.runDiffers');
      const total = result.engine.totals;
      if (
        person.totals.gross !== total.gross.toString() ||
        person.totals.deductions !== total.deductions.toString() ||
        person.totals.net !== total.net.toString()
      )
        throw new ConflictError('errors.settlements.runDiffers');
      await t.audit({
        action: 'settlements.settlement.run_matched',
        entityType: AUDIT.settlement,
        entityId: row.id,
        metadata: { runId: event.runId },
      });
    }
  });

  registerRunPaidHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    const t = trustedSession(s);
    const runPeople = await runPeopleLocked(
      delegated(s, ['payroll.run.read', 'payroll.result.read']),
      { runId: event.runId },
    );
    const paidHere = new Set(
      runPeople.filter((p) => p.mode === 'full' && p.state === 'included').map((p) => p.personId),
    );
    for (const row of await carried(t, event, [...paidHere])) {
      if (row.onHold) continue;
      await moveSettlement(
        t,
        row,
        'paid',
        { paidRunId: event.runId, paidOn: event.payDate, statementState: 'queued' },
        'paid',
      );
    }
    // Bonus runs paid with this run.
    const due = await t.tx
      .select()
      .from(bonusRuns)
      .where(
        and(
          eq(bonusRuns.orgId, t.actor.orgId),
          eq(bonusRuns.legalEntityId, event.legalEntityId),
          eq(bonusRuns.payMonth, event.periodFrom),
          eq(bonusRuns.status, 'approved'),
        ),
      );
    if (event.kind !== 'regular') return;
    for (const run of due) {
      await t.tx
        .update(bonusRunPeople)
        .set({ paidRunId: event.runId })
        .where(
          and(eq(bonusRunPeople.runId, run.id), inArray(bonusRunPeople.personId, [...paidHere])),
        );
      await t.tx
        .update(bonusRuns)
        .set({ status: 'paid', paidRunId: event.runId, paidOn: event.payDate })
        .where(eq(bonusRuns.id, run.id));
      await t.audit({
        action: 'settlements.bonus_run.paid',
        entityType: AUDIT.bonusRun,
        entityId: run.id,
        metadata: { runId: event.runId },
      });
    }
  });
}
