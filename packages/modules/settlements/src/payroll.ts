import { and, eq, gte, inArray, isNull, lte, ne } from '@solarhr/db/orm';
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
import { bonusRunSettled, itemWords } from './pure';
import { digestOf, moveSettlement, resultOf, storedOf } from './settlements';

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
      // A leaver with a settlement in progress or paid is paid any approved bonus by the settlement
      // (review 1, 2): never by the run as well.
      const leavers = new Set(
        (
          await t.tx
            .select({ personId: settlements.personId })
            .from(settlements)
            .where(
              and(
                eq(settlements.orgId, t.actor.orgId),
                ne(settlements.status, 'cancelled'),
                lte(settlements.lastWorkingDay, run.periodTo),
                inArray(
                  settlements.personId,
                  people.map((p) => p.personId),
                ),
              ),
            )
        ).map((r) => r.personId),
      );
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
            isNull(bonusRunPeople.paidRunId),
            inArray(
              bonusRunPeople.personId,
              people.map((p) => p.personId),
            ),
          ),
        );
      for (const { person, bonus } of rows) {
        if (!person.resultEnc || person.outcome === 'excluded' || leavers.has(person.personId))
          continue;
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
    const releases = new Set(
      runPeople.map((p) => p.releasesRowId).filter((x): x is string => x !== null),
    );
    // Every settlement not yet paid whose leaver this run computes in full for the leaving month.
    const pending = await carried(
      t,
      event,
      [...byPerson.keys()],
      ['draft', 'verifying', 'verified', 'approved'],
    );
    for (const row of pending) {
      const person = byPerson.get(row.personId)!;
      if (row.status !== 'approved') throw new ConflictError('errors.settlements.openForRun');
      // A held settlement, or a leaver held in this run: the final month must wait outside the run
      // (exclude the person); a supplementary run of the month pays it with the settlement (review 5).
      if (row.onHold) throw new ConflictError('errors.settlements.heldForRun');
      if (person.state !== 'included') throw new ConflictError('errors.settlements.excludeLeaver');
      const result: SettlementResult | null = await sealedResult(t, row);
      if (!result || digestOf(t.actor.orgId, result) !== row.approvedDigest)
        throw new ConflictError('errors.settlements.runDiffers');
      const total = result.engine.totals;
      if (
        person.totals.gross !== total.gross.toString() ||
        person.totals.deductions !== total.deductions.toString() ||
        person.totals.net !== total.net.toString()
      )
        throw new ConflictError('errors.settlements.runDiffers');
      // Pay held earlier counts as payable in the settlement: this run must release it (review 10).
      const { heldRows } = await storedOf(t, row);
      if (heldRows.some((h) => !releases.has(h.rowId)))
        throw new ConflictError('errors.settlements.releaseHeldPay');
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
    const touchedBonusRuns = new Set<string>();
    for (const row of await carried(t, event, [...paidHere])) {
      if (row.onHold) continue;
      await moveSettlement(
        t,
        row,
        'paid',
        { paidRunId: event.runId, paidOn: event.payDate, statementState: 'queued' },
        'paid',
      );
      // The earlier bonus this settlement paid is paid in its bonus run too.
      const { bonusRows } = await storedOf(t, row);
      if (bonusRows.length > 0) {
        const marked = await t.tx
          .update(bonusRunPeople)
          .set({ paidRunId: event.runId })
          .where(and(inArray(bonusRunPeople.id, bonusRows), isNull(bonusRunPeople.paidRunId)))
          .returning({ runId: bonusRunPeople.runId });
        marked.forEach((m) => touchedBonusRuns.add(m.runId));
      }
    }
    // Bonus paid with this regular run: only the people this run paid (whatever their pay group).
    if (event.kind === 'regular') {
      const due = await t.tx
        .select({ id: bonusRuns.id })
        .from(bonusRuns)
        .where(
          and(
            eq(bonusRuns.orgId, t.actor.orgId),
            eq(bonusRuns.legalEntityId, event.legalEntityId),
            eq(bonusRuns.payMonth, event.periodFrom),
            eq(bonusRuns.status, 'approved'),
          ),
        );
      for (const run of due) {
        const paidLines = runPeople.filter(
          (p) =>
            paidHere.has(p.personId) &&
            p.lines.some((l) => l.code.startsWith(`oneoff.src.${BONUS_SOURCE}.`)),
        );
        if (paidLines.length > 0)
          await t.tx
            .update(bonusRunPeople)
            .set({ paidRunId: event.runId })
            .where(
              and(
                eq(bonusRunPeople.runId, run.id),
                isNull(bonusRunPeople.paidRunId),
                inArray(
                  bonusRunPeople.personId,
                  paidLines.map((p) => p.personId),
                ),
              ),
            );
        touchedBonusRuns.add(run.id);
      }
    }
    // A bonus run is paid once every payable person in it is paid (review 2, 3).
    for (const runId of touchedBonusRuns) {
      const people = await t.tx
        .select()
        .from(bonusRunPeople)
        .where(eq(bonusRunPeople.runId, runId));
      if (
        !bonusRunSettled(
          people.map((p) => ({
            outcome: p.outcome,
            settledElsewhere: p.settledElsewhere,
            paid: p.paidRunId !== null,
          })),
        )
      )
        continue;
      const [updated] = await t.tx
        .update(bonusRuns)
        .set({ status: 'paid', paidRunId: event.runId, paidOn: event.payDate })
        .where(and(eq(bonusRuns.id, runId), eq(bonusRuns.status, 'approved')))
        .returning({ id: bonusRuns.id });
      if (updated)
        await t.audit({
          action: 'settlements.bonus_run.paid',
          entityType: AUDIT.bonusRun,
          entityId: runId,
          metadata: { runId: event.runId },
        });
    }
  });
}
