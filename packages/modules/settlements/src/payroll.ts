import { and, eq, gte, inArray, isNull, lte, ne, or, sql } from '@solarhr/db/orm';
import {
  bonusRunPeople,
  bonusRuns,
  employments,
  payrollRunPeople,
  settlements,
  type SettlementRow,
} from '@solarhr/db';
import { ConflictError, type ScopedSession } from '@solarhr/core';
import {
  paidReleases,
  registerFormerPaymentCheck,
  registerPayrollInputSource,
  type FormerPaymentFinding,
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
  OVERTIME_OWED_SOURCE,
  SEAL,
  SETTLEMENT_SOURCE,
  SETTLEMENT_SOURCE_LABEL,
} from './constants';
import { can, delegated, trustedSession, unsealJson } from './context';
import { owedExtraPayable, registerOvertimeOwedPayroll } from './overtime-owed';
import { settlementPermissions as p } from './permissions';
import { settlementsResource } from './resources';
import { bonusRunSettled, itemWords, runMayTake } from './pure';
import { claimRows, lockDueRows, markClaimsPaid, releaseRunClaims } from './claims';
import { serviceSince } from './employed';
import {
  carriedByLockedRun,
  digestOf,
  moveSettlement,
  paidAsOneOff,
  resultOf,
  storedOf,
  noPayRunCause,
} from './settlements';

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

/** The employments of these people that overlap the run's period. */
async function employedIn(
  t: ScopedSession,
  run: { periodFrom: string; periodTo: string },
  people: readonly { employmentId: string }[],
): Promise<Set<string>> {
  if (people.length === 0) return new Set();
  const rows = await t.tx
    .select({ id: employments.id })
    .from(employments)
    .where(
      and(
        eq(employments.orgId, t.actor.orgId),
        inArray(
          employments.id,
          people.map((p) => p.employmentId),
        ),
        // Counting earlier seats: someone who moved after the period was employed in it (WP-55).
        sql`${serviceSince(employments)} <= ${run.periodTo}::date`,
        or(isNull(employments.endDate), gte(employments.endDate, run.periodFrom)),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

const lockedPeople = (s: ScopedSession, runId: string) =>
  runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), { runId });

/**
 * An approved settlement with nothing left to pay, with owed extra work beside it that would price
 * above nothing, once tax has seen the person's last salary: null otherwise. A payment after exit is
 * taxed on what is recorded by then, and the leaving month's run never counts a later month's
 * payment, so nothing goes ahead of the locked run that carries the settlement. No other condition
 * is taken as proof: a supplementary run of that month can still carry it at any time.
 * `moneyDue`: the person owes the company under it.
 */
async function onlyOwedExtraWaits(
  t: ScopedSession,
  row: SettlementRow,
): Promise<{ moneyDue: boolean } | null> {
  const result = await resultOf(t, row);
  if (result === null || result.totals.payable !== 0n) return null;
  if (!(await carriedByLockedRun(t, row))) return null;
  return (await owedExtraPayable(t, row)) ? { moneyDue: result.totals.recoverable > 0n } : null;
}

/** The key settlements registers its former-payment check under (processes require it by name). */
export const FORMER_PAYMENT_CHECK = 'settlements';

/**
 * WP-39, for payroll's former-payment registry (decided): a final settlement for a death (not
 * cancelled) means the dues go to a nominee or heirs outside payroll, never through payroll after
 * they left; an approved settlement not yet paid is paid by a run of the month they left, with its
 * levies (`carried` only gives a settlement to a run of its leaving month), never as one-off items
 * after exit, and never beside them. One with nothing left to pay (nothing payable, or only money
 * due from the person) is never paid by any run, so it does not stand in front of extra work owed to
 * them: what is due from them is not set against it here. Death is final for a person, so any such
 * settlement of theirs counts. `told`: the asking session may read that settlement (its own scope).
 */
export async function settlementFindings(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, FormerPaymentFinding>> {
  const out = new Map<string, FormerPaymentFinding>();
  if (personIds.length === 0) return out;
  const t = trustedSession(s);
  const rows = await t.tx
    .select()
    .from(settlements)
    .where(
      and(
        eq(settlements.orgId, t.actor.orgId),
        inArray(settlements.personId, [...new Set(personIds)]),
        ne(settlements.status, 'cancelled'),
        or(eq(settlements.reason, 'death'), eq(settlements.status, 'approved')),
      ),
    )
    .orderBy(settlements.id);
  const told = async (row: SettlementRow) =>
    can(s, p['settlements.settlement.read']) &&
    (await s.allows(settlementsResource, p['settlements.settlement.read'], row));
  for (const row of rows) {
    const reason = row.reason === 'death' ? 'not_through_payroll' : 'settlement_unpaid';
    const had = out.get(row.personId);
    if (had?.reason === 'not_through_payroll' && reason !== 'not_through_payroll') continue;
    const seen = await told(row);
    const owedOnly = reason === 'settlement_unpaid' ? await onlyOwedExtraWaits(t, row) : null;
    // Lifted for owed work only if every unpaid settlement of theirs allows it.
    const only = owedOnly && (!had || had.only) ? [OVERTIME_OWED_SOURCE] : undefined;
    // Refused because it is not paid: where no run can be made for its month, that is the cause.
    const noRun = reason === 'settlement_unpaid' && !only ? await noPayRunCause(s, row) : null;
    const moneyDue = Boolean(had?.moneyDue || owedOnly?.moneyDue);
    out.set(row.personId, {
      reason,
      told: had?.reason === reason ? had.told || seen : seen,
      ...(only ? { only, moneyDue } : {}),
      ...((noRun ?? had?.noPayRun) && !only ? { noPayRun: (noRun ?? had?.noPayRun)! } : {}),
    });
  }
  return out;
}

let registered = false;

export function registerSettlementPayroll(): void {
  if (registered) return;
  registered = true;
  registerOvertimeOwedPayroll();

  // Payroll asks before anyone is paid after exit (WP-39; `settlementFindings`).
  registerFormerPaymentCheck(FORMER_PAYMENT_CHECK, (s, people) =>
    settlementFindings(
      s,
      people.map((x) => x.personId),
    ),
  );

  registerPayrollInputSource({
    key: SETTLEMENT_SOURCE,
    label: SETTLEMENT_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind === 'off_cycle') return out;
      const t = trustedSession(s);
      // Never to someone the run pays after exit (WP-39): a settlement is paid by a run of its
      // leaving month, where the leaver is a member and its levies are worked out. `carried` would
      // not give it to a later month anyway; this says so rather than relying on the dates.
      const rows = await carried(
        t,
        run,
        people.filter((p) => !p.afterExit).map((p) => p.personId),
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
    async load(s, { run, people, purpose }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind === 'off_cycle' || people.length === 0) return out;
      const t = trustedSession(s);
      // This run's person rows: the claimants (review 3: a row is carried only under its claim).
      const here = await t.tx
        .select({
          id: payrollRunPeople.id,
          personId: payrollRunPeople.personId,
          mode: payrollRunPeople.mode,
        })
        .from(payrollRunPeople)
        .where(eq(payrollRunPeople.runId, run.id));
      const rowOf = new Map(here.map((h) => [h.personId, h]));
      // Only people the run will compute: an employment that overlaps the period (the run refuses
      // anyone else, so they must not take a claim either), or a former employee the run pays after
      // exit (WP-39: added to a supplementary run for one-off payments, under the same claim rules).
      const employed = await employedIn(
        t,
        run,
        people.filter((p) => !p.afterExit),
      );
      const wanted = new Set(
        people.filter((p) => p.afterExit || employed.has(p.employmentId)).map((p) => p.personId),
      );
      // A compute commits: it locks the rows and takes their claims. A read (the fingerprint, the
      // checks, the pay preview) answers what a compute would carry now, and locks and writes nothing.
      const compute = purpose === 'compute';
      const due = await lockDueRows(t, {
        personIds: here.filter((h) => wanted.has(h.personId)).map((h) => h.personId),
        legalEntityId: run.legalEntityId,
        lock: compute,
      });
      // Which rows a person in this run may take: the regular run and people the regular run left
      // out (full here) take the pay month's rows; someone added for one-off payments to a
      // supplementary run takes any of their rows nobody else has claimed.
      const mayTake = (personId: string, payMonth: string) =>
        runMayTake({
          runKind: run.kind,
          mode: rowOf.get(personId)?.mode ?? '',
          runMonth: run.periodFrom,
          payMonth,
        });
      for (const person of new Set(due.map((d) => d.row.personId))) {
        const mine = due.filter((d) => d.row.personId === person && mayTake(person, d.payMonth));
        const claimant = rowOf.get(person);
        if (!claimant || mine.length === 0) continue;
        const carriedRows = await claimRows(
          t,
          mine.map((d) => d.row),
          { kind: 'run', runPersonId: claimant.id },
          compute ? { take: true, audit: { by: s, why: 'run_computed' } } : { take: false },
        );
        const items: PayrollInputItem[] = [];
        for (const row of carriedRows) {
          if (!row.resultEnc) continue;
          const bonus = mine.find((d) => d.row.id === row.id)!;
          const outcome = await unsealJson<BonusOutcome & { exGratiaCategory: string }>(
            t,
            SEAL.bonusPerson,
            row.resultEnc,
          );
          const year = `${bonus.yearFrom.slice(0, 4)}-${bonus.yearTo.slice(2, 4)}`;
          const suffix = carriedRows.length > 1 ? `_${year.replace('-', '_')}` : '';
          if (outcome.bonus > 0n)
            items.push({
              code: `bonus${suffix}`,
              label: `Statutory bonus ${year} at ${outcome.rateApplied}%`,
              kind: 'earning',
              amount: outcome.bonus,
              category: 'statutory_bonus',
              taxable: true,
            });
          if (outcome.exGratia > 0n)
            items.push({
              code: `ex_gratia${suffix}`,
              label: `Ex-gratia ${year} (company policy)`,
              kind: 'earning',
              amount: outcome.exGratia,
              category: outcome.exGratiaCategory || 'other_excluded',
              taxable: true,
            });
        }
        if (items.length > 0) out.set(person, items);
      }
      return out;
    },
  });

  registerRunLockedHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    const t = trustedSession(s);
    // Excluded people are not in this list: an excluded leaver is never carried by this run.
    const runPeople = await lockedPeople(s, event.runId);
    // One row per person: paid in full, or added for one-off payments (which carries only a
    // settlement worked out for a month already paid).
    const byPerson = new Map(
      runPeople.filter((p) => p.mode !== 'release').map((p) => [p.personId, p]),
    );
    // One definition with payroll-run's lock and the paid hook: a release paid by an included row.
    const releases = new Set(paidReleases(runPeople));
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
      if (person.mode === 'one_off' && !(await paidAsOneOff(t, row))) continue;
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
      // The earlier bonus it pays must still be its own claim (review 3).
      if (bonusRows.length > 0) {
        const own = await t.tx
          .select({ id: bonusRunPeople.id })
          .from(bonusRunPeople)
          .where(
            and(
              inArray(bonusRunPeople.id, bonusRows),
              eq(bonusRunPeople.claimSettlementId, row.id),
              isNull(bonusRunPeople.paidRunId),
            ),
          );
        if (own.length !== bonusRows.length)
          throw new ConflictError('errors.settlements.bonusClaimLost');
      }
      await t.audit({
        action: 'settlements.settlement.run_matched',
        entityType: AUDIT.settlement,
        entityId: row.id,
        metadata: { runId: event.runId },
      });
    }
    // Bonus claims (review 3): people excluded from this run carry nothing, so their claims end;
    // everyone with a bonus line must hold the claim of what it pays.
    const rowsHere = await t.tx
      .select({
        id: payrollRunPeople.id,
        personId: payrollRunPeople.personId,
        state: payrollRunPeople.state,
      })
      .from(payrollRunPeople)
      .where(eq(payrollRunPeople.runId, event.runId));
    await releaseRunClaims(
      t,
      rowsHere.filter((r) => r.state === 'excluded').map((r) => r.id),
      { by: s, why: 'person_excluded' },
    );
    const idOf = new Map(rowsHere.map((r) => [r.personId, r.id]));
    for (const p of runPeople.filter(hasBonus)) {
      const claimant = idOf.get(p.personId);
      const held = claimant
        ? await t.tx
            .select({ id: bonusRunPeople.id })
            .from(bonusRunPeople)
            .where(
              and(eq(bonusRunPeople.claimRunPersonId, claimant), isNull(bonusRunPeople.paidRunId)),
            )
        : [];
      if (held.length === 0) throw new ConflictError('errors.settlements.bonusClaimLost');
    }
  });

  registerRunPaidHook(async (s, event) => {
    if (event.kind === 'off_cycle') return;
    const t = trustedSession(s);
    const runPeople = await lockedPeople(s, event.runId);
    const paidHere = new Map(
      runPeople
        .filter((p) => p.mode !== 'release' && p.state === 'included')
        .map((p) => [p.personId, p.mode]),
    );
    const touchedBonusRuns = new Set<string>();
    const paidSettlements: string[] = [];
    for (const row of await carried(t, event, [...paidHere.keys()])) {
      if (row.onHold) continue;
      if (paidHere.get(row.personId) === 'one_off' && !(await paidAsOneOff(t, row))) continue;
      await moveSettlement(
        t,
        row,
        'paid',
        { paidRunId: event.runId, paidOn: event.payDate, statementState: 'queued' },
        'paid',
      );
      paidSettlements.push(row.id);
    }
    // Rows paid by their claimant only (review 3): the settlements this run paid, the people this
    // run paid (not those held), and held rows of earlier runs this run releases.
    const rowsHere = await t.tx
      .select({
        id: payrollRunPeople.id,
        state: payrollRunPeople.state,
        releasesRowId: payrollRunPeople.releasesRowId,
      })
      .from(payrollRunPeople)
      .where(eq(payrollRunPeople.runId, event.runId));
    // Only rows this run pays: a release counts when its row is included (review 7).
    const runPersonIds = [
      ...rowsHere.filter((r) => r.state === 'included').map((r) => r.id),
      ...paidReleases(rowsHere),
    ];
    for (const runId of await markClaimsPaid(
      t,
      { runId: event.runId, runPersonIds, settlementIds: paidSettlements },
      s,
    ))
      touchedBonusRuns.add(runId);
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
