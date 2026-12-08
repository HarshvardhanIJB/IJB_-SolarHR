import { and, eq, gte, inArray, isNotNull, isNull, lte } from '@solarhr/db/orm';
import {
  bonusRunPeople,
  bonusRuns,
  payrollRunPeople,
  payrollRuns,
  settlements,
  type SettlementRow,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  registerPayrollInputSource,
  registerRunLockedHook,
  registerRunPaidHook,
  runPeopleLocked,
  type LockedPerson,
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
import { bonusPayerOf } from './service';
import { digestOf, moveSettlement, resultOf, storedOf } from './settlements';

/*
 * Paying through payroll (PAY-13, PAY-14). An approved settlement that is not held is carried by
 * the payroll run of its leaving month (regular, or supplementary when the leaver was left out of
 * the regular run): the source gives its items (encashment, notice, gratuity, bonus, ex-gratia,
 * recoveries); the run computes the final month with them, so the payslip, register, bank file,
 * journal and statutory filings follow from the run as for everyone else.
 *
 * The lock hook looks only at the people the run pays in full: `runPeopleLocked` leaves out anyone
 * excluded from the run, so excluding a leaver always clears every settlement refusal (review N1).
 * For a leaver the run computes in full, in this order:
 *   held inside the run            → `excludeLeaver`  (lift the hold, exclude the person)
 *   settlement not approved yet    → `openForRun`     (approve it, or exclude the person)
 *   settlement on hold             → `heldForRun`     (lift the settlement hold, or exclude)
 *   figures differ from approval   → `runDiffers`     (reopen the settlement, approve again)
 *   earlier held pay not released  → `releaseHeldPay` (select the release in this run)
 *   its bonus paid elsewhere       → `bonusPaidElsewhere` (reopen the settlement, approve again)
 * and for anyone the run pays a bonus row that a settlement pays → `bonusBySettlement` (compute
 * the run again: the source then leaves the row out). The settlement rows are locked for the rest
 * of the lock, so a reopen waits for it and then sees the run locked (review N2).
 * When the run is paid, the settlement is paid. A bonus run is paid when every person it pays has
 * been paid: by the regular run of its pay month, by a supplementary run of that month for someone
 * left out of the regular run, by the run that releases a hold of that month, or by a settlement.
 */

const BONUS_PREFIX = `oneoff.src.${BONUS_SOURCE}.`;
const hasBonus = (p: LockedPerson) => p.lines.some((l) => l.code.startsWith(BONUS_PREFIX));

/** Settlements of a run's entity, in the given stages, whose last working day falls in the run's period. */
async function carried(
  t: ScopedSession,
  run: { legalEntityId: string; periodFrom: string; periodTo: string },
  personIds: readonly string[],
  statuses: readonly string[] = ['approved'],
  options: { lock?: boolean } = {},
): Promise<SettlementRow[]> {
  if (personIds.length === 0) return [];
  const q = t.tx
    .select()
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, t.actor.orgId),
        eq(settlements.legalEntityId, run.legalEntityId),
        inArray(settlements.status, [...statuses]),
        gte(settlements.lastWorkingDay, run.periodFrom),
        lte(settlements.lastWorkingDay, run.periodTo),
        inArray(settlements.personId, [...personIds]),
      ),
    )
    .orderBy(settlements.id);
  return options.lock ? q.for('update') : q;
}

/** Approved bonus-run rows of an entity's pay month for these people, not yet paid. */
async function dueBonusRows(
  t: ScopedSession,
  input: { legalEntityId: string; payMonth: string; personIds: readonly string[] },
) {
  if (input.personIds.length === 0) return [];
  return t.tx
    .select({ person: bonusRunPeople, bonus: bonusRuns })
    .from(bonusRunPeople)
    .innerJoin(bonusRuns, eq(bonusRuns.id, bonusRunPeople.runId))
    .where(
      and(
        eq(bonusRuns.orgId, t.actor.orgId),
        eq(bonusRuns.legalEntityId, input.legalEntityId),
        eq(bonusRuns.payMonth, input.payMonth),
        eq(bonusRuns.status, 'approved'),
        eq(bonusRunPeople.settledElsewhere, false),
        isNull(bonusRunPeople.paidRunId),
        inArray(bonusRunPeople.personId, [...input.personIds]),
      ),
    );
}

const lockedPeople = (s: ScopedSession, runId: string) =>
  runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), { runId });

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
        const result = await resultOf(t, row);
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
      if (run.kind === 'off_cycle' || people.length === 0) return out;
      const t = trustedSession(s);
      let personIds = people.map((p) => p.personId);
      if (run.kind === 'supplementary') {
        // People the regular run of the month left out (computed in full here), and people added
        // for one-off payments whose regular run of the month is already paid without their bonus
        // (a settlement that was to pay it was cancelled afterwards): never someone whose regular
        // run is still unpaid, which may yet pay it.
        const here = await t.tx
          .select({ personId: payrollRunPeople.personId, mode: payrollRunPeople.mode })
          .from(payrollRunPeople)
          .where(eq(payrollRunPeople.runId, run.id));
        const full = new Set(here.filter((h) => h.mode === 'full').map((h) => h.personId));
        const oneOff = here.filter((h) => h.mode === 'one_off').map((h) => h.personId);
        const settledRegular = oneOff.length
          ? await t.tx
              .select({ personId: payrollRunPeople.personId })
              .from(payrollRunPeople)
              .innerJoin(payrollRuns, eq(payrollRuns.id, payrollRunPeople.runId))
              .where(
                and(
                  eq(payrollRuns.orgId, t.actor.orgId),
                  eq(payrollRuns.legalEntityId, run.legalEntityId),
                  eq(payrollRuns.kind, 'regular'),
                  eq(payrollRuns.status, 'paid'),
                  eq(payrollRuns.periodFrom, run.periodFrom),
                  eq(payrollRunPeople.mode, 'full'),
                  eq(payrollRunPeople.state, 'included'),
                  inArray(payrollRunPeople.personId, oneOff),
                ),
              )
          : [];
        const late = new Set(settledRegular.map((r) => r.personId));
        personIds = personIds.filter((id) => full.has(id) || late.has(id));
      }
      const rows = await dueBonusRows(t, {
        legalEntityId: run.legalEntityId,
        payMonth: run.periodFrom,
        personIds,
      });
      // One rule for who pays a bonus row (review N5): a settlement of the same service pays it.
      const payers = await bonusPayerOf(
        t,
        rows.map(({ person }) => ({
          personId: person.personId,
          employmentId: person.employmentId,
        })),
      );
      for (const [i, { person, bonus }] of rows.entries()) {
        if (!person.resultEnc || person.outcome === 'excluded' || payers[i] !== null) continue;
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
    // Excluded people are not in this list: an excluded leaver is never carried by this run.
    const runPeople = await lockedPeople(s, event.runId);
    const full = runPeople.filter((p) => p.mode === 'full');
    const byPerson = new Map(full.map((p) => [p.personId, p]));
    const releases = new Set(
      runPeople.map((p) => p.releasesRowId).filter((x): x is string => x !== null),
    );
    // Every settlement not yet paid whose leaver this run computes in full for the leaving month,
    // locked until the lock commits (a reopen waits, then sees the run locked).
    const pending = await carried(
      t,
      event,
      [...byPerson.keys()],
      ['draft', 'verifying', 'verified', 'approved'],
      { lock: true },
    );
    for (const row of pending) {
      const person = byPerson.get(row.personId)!;
      // Held inside this run: the final month would wait without the settlement. Exclude instead.
      if (person.state !== 'included') throw new ConflictError('errors.settlements.excludeLeaver');
      if (row.status !== 'approved') throw new ConflictError('errors.settlements.openForRun');
      // A held settlement: the final month waits outside the run (exclude the person); a
      // supplementary run of the month pays it with the settlement once the hold is lifted.
      if (row.onHold) throw new ConflictError('errors.settlements.heldForRun');
      const result: SettlementResult | null = await resultOf(t, row);
      if (!result || digestOf(t.actor.orgId, result) !== row.approvedDigest)
        throw new ConflictError('errors.settlements.runDiffers');
      const total = result.engine.totals;
      if (
        person.totals.gross !== total.gross.toString() ||
        person.totals.deductions !== total.deductions.toString() ||
        person.totals.net !== total.net.toString()
      )
        throw new ConflictError('errors.settlements.runDiffers');
      const { heldRows, bonusRows } = await storedOf(t, row);
      // Pay held earlier counts as payable in the settlement: this run must release it.
      if (heldRows.some((h) => !releases.has(h.rowId)))
        throw new ConflictError('errors.settlements.releaseHeldPay');
      // The earlier bonus the settlement pays must not have been paid by another run meanwhile.
      if (bonusRows.length > 0) {
        const paidElsewhere = await t.tx
          .select({ id: bonusRunPeople.id })
          .from(bonusRunPeople)
          .where(and(inArray(bonusRunPeople.id, bonusRows), isNotNull(bonusRunPeople.paidRunId)));
        if (paidElsewhere.length > 0)
          throw new ConflictError('errors.settlements.bonusPaidElsewhere');
      }
      await t.audit({
        action: 'settlements.settlement.run_matched',
        entityType: AUDIT.settlement,
        entityId: row.id,
        metadata: { runId: event.runId },
      });
    }
    // A bonus row a settlement pays is never paid by this run as well (one rule, review N5).
    const withBonus = runPeople.filter(hasBonus).map((p) => p.personId);
    const rows = await dueBonusRows(t, {
      legalEntityId: event.legalEntityId,
      payMonth: event.periodFrom,
      personIds: withBonus,
    });
    const payers = await bonusPayerOf(
      t,
      rows.map(({ person }) => ({ personId: person.personId, employmentId: person.employmentId })),
    );
    if (payers.some((x) => x !== null))
      throw new ConflictError('errors.settlements.bonusBySettlement');
  });

  registerRunPaidHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    const t = trustedSession(s);
    const runPeople = await lockedPeople(s, event.runId);
    const paidHere = new Set(
      runPeople.filter((p) => p.mode === 'full' && p.state === 'included').map((p) => p.personId),
    );
    const touchedBonusRuns = new Set<string>();
    const mark = async (
      payMonth: string,
      personIds: readonly string[],
      runIds?: readonly string[],
    ) => {
      const due = await dueBonusRows(t, {
        legalEntityId: event.legalEntityId,
        payMonth,
        personIds,
      });
      const ids = due
        .filter(({ bonus }) => !runIds || runIds.includes(bonus.id))
        .map(({ person }) => person.id);
      if (ids.length === 0) return;
      const marked = await t.tx
        .update(bonusRunPeople)
        .set({ paidRunId: event.runId })
        .where(and(inArray(bonusRunPeople.id, ids), isNull(bonusRunPeople.paidRunId)))
        .returning({ runId: bonusRunPeople.runId });
      marked.forEach((m) => touchedBonusRuns.add(m.runId));
    };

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
    // Bonus items this run paid (regular run of the pay month, or a supplementary run of it for
    // someone the regular run left out): only people paid here, whatever their pay group.
    await mark(
      event.periodFrom,
      runPeople.filter((p) => p.state === 'included' && hasBonus(p)).map((p) => p.personId),
    );
    // A bonus held with the pay month's pay is paid by the run that releases the hold (review N6).
    for (const p of runPeople) {
      if (!p.releasedFrom) continue;
      const earlier = (await lockedPeople(s, p.releasedFrom.runId)).find(
        (x) => x.personId === p.personId,
      );
      if (earlier && hasBonus(earlier)) await mark(p.releasedFrom.periodFrom, [p.personId]);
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
