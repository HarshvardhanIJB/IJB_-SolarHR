import { and, asc, eq, inArray, isNull, lte, or } from '@solarhr/db/orm';
import { loanInstalments, loanRecoveries, loans } from '@solarhr/db';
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
import { outstandingByLoan } from './loans';
import { instalmentCode, monthStart, parseLoanLine } from './pure';

/*
 * Taking instalments through payroll (CMP-10). Each regular run asks this source for the instalments
 * due: every scheduled instalment of a loan that was paid out, whose month has come (a skipped month
 * is therefore asked again, with the next). They go in as recoveries of type `loan`: the engine takes
 * what net pay and the deduction cap allow and carries the rest forward by its own rule, naming the
 * instalment in the carried line. When the run is locked the hook writes down what was taken (a
 * locked run's instalment is never changed afterwards, the database refuses it): instalments taken in
 * full are recovered, a shortfall is `short` with the amount carried shown, and the carried amount is
 * credited as the engine takes it in later runs. A loan whose balance reaches zero is closed.
 *
 * A reversal follows the run's own rules: this module has none of its own. Nothing is written until a
 * run is locked, and a run that is cancelled or recomputed before then changes nothing here.
 */

let registered = false;

/** The instalments a run asks for, with their loans, for the given people. */
async function dueInstalments(
  s: ScopedSession,
  run: { legalEntityId: string; periodTo: string; payDate: string },
  personIds: readonly string[],
  lock: boolean,
) {
  if (personIds.length === 0) return [];
  const query = s.tx
    .select({ inst: loanInstalments, loan: loans })
    .from(loanInstalments)
    .innerJoin(loans, eq(loans.id, loanInstalments.loanId))
    .where(
      and(
        eq(loans.orgId, s.actor.orgId),
        inArray(loans.personId, [...personIds]),
        inArray(loans.status, ['disbursed', 'repaying']),
        eq(loanInstalments.status, 'scheduled'),
        lte(loanInstalments.dueMonth, monthStart(run.periodTo)),
        lte(loans.disbursedOn, run.payDate),
        or(isNull(loans.legalEntityId), eq(loans.legalEntityId, run.legalEntityId)),
      ),
    )
    .orderBy(asc(loans.personId), asc(loanInstalments.dueMonth), asc(loanInstalments.no));
  return lock ? query.for('update', { of: loanInstalments }) : query;
}

async function onLocked(s: ScopedSession, event: RunMoveEvent): Promise<void> {
  const t = trustedSession(s);
  const people = await runPeopleLocked(delegated(s, ['payroll.run.read', 'payroll.result.read']), {
    runId: event.runId,
  });
  const touched = new Set<string>();

  // 1. The instalments this run asked for (regular runs only): taken in full, or short.
  if (event.kind === 'regular') {
    const full = people.filter((x) => x.mode === 'full' && !x.afterExit);
    const due = await dueInstalments(
      t,
      { legalEntityId: event.legalEntityId, periodTo: event.periodTo, payDate: event.payDate },
      full.map((x) => x.personId),
      true,
    );
    const byPerson = new Map(full.map((x) => [x.personId, x]));
    for (const { inst, loan } of due) {
      const person = byPerson.get(loan.personId)!;
      const line = person.lines.find((l) => {
        const parsed = parseLoanLine(l.code);
        return parsed?.part === 'instalment' && parsed.instalmentId === inst.id;
      });
      const taken = line ? BigInt(line.amount) : 0n;
      if (taken < 0n || taken > inst.amountPaise)
        throw new ConflictError('errors.loans.runMismatch');
      await t.tx
        .update(loanInstalments)
        .set({
          status: taken === inst.amountPaise ? 'recovered' : 'short',
          runId: event.runId,
          recoveredPaise: taken,
          carriedPaise: inst.amountPaise - taken,
        })
        .where(eq(loanInstalments.id, inst.id));
      if (taken > 0n)
        await t.tx.insert(loanRecoveries).values({
          orgId: t.actor.orgId,
          loanId: loan.id,
          instalmentId: inst.id,
          runId: event.runId,
          kind: 'instalment',
          amountPaise: taken,
          onDate: event.payDate,
          createdBy: s.actor.userId,
        });
      touched.add(loan.id);
    }
  }

  // 2. Shortfalls the engine took in this run (any kind of run that carries them).
  for (const person of people) {
    for (const line of person.lines) {
      const parsed = parseLoanLine(line.code);
      if (!parsed || parsed.part !== 'carried') continue;
      const taken = BigInt(line.amount);
      if (taken <= 0n) continue;
      const [row] = await t.tx
        .select({ inst: loanInstalments, loan: loans })
        .from(loanInstalments)
        .innerJoin(loans, eq(loans.id, loanInstalments.loanId))
        .where(and(eq(loans.orgId, t.actor.orgId), eq(loanInstalments.id, parsed.instalmentId)))
        .for('update', { of: loanInstalments });
      if (!row || row.inst.status !== 'short' || taken > row.inst.carriedPaise)
        throw new ConflictError('errors.loans.runMismatch');
      const carried = row.inst.carriedPaise - taken;
      await t.tx
        .update(loanInstalments)
        .set({
          status: carried === 0n ? 'recovered' : 'short',
          recoveredPaise: row.inst.recoveredPaise + taken,
          carriedPaise: carried,
        })
        .where(eq(loanInstalments.id, row.inst.id));
      await t.tx.insert(loanRecoveries).values({
        orgId: t.actor.orgId,
        loanId: row.loan.id,
        instalmentId: row.inst.id,
        runId: event.runId,
        kind: 'carried',
        amountPaise: taken,
        onDate: event.payDate,
        createdBy: s.actor.userId,
      });
      touched.add(row.loan.id);
    }
  }

  // 3. Loans now repaying, or closed when nothing is owed.
  if (touched.size === 0) return;
  const rows = await t.tx
    .select()
    .from(loans)
    .where(and(eq(loans.orgId, t.actor.orgId), inArray(loans.id, [...touched])))
    .for('update');
  const taken = await outstandingByLoan(t.tx, t.actor.orgId, [...touched]);
  for (const loan of rows) {
    const balance = loan.principalPaise - (taken.get(loan.id) ?? 0n);
    if (balance < 0n) throw new ConflictError('errors.loans.runMismatch');
    if (balance === 0n) {
      await t.tx
        .update(loans)
        .set({ status: 'closed', closeReason: 'repaid', closedOn: event.payDate })
        .where(eq(loans.id, loan.id));
    } else if (loan.status === 'disbursed') {
      await t.tx.update(loans).set({ status: 'repaying' }).where(eq(loans.id, loan.id));
    }
    await t.audit({
      action: 'loans.loan.recovered',
      entityType: AUDIT.recovery,
      entityId: loan.id,
      after: { runId: event.runId, balance: balance.toString() },
    });
  }
}

export function registerLoanPayrollSource(): void {
  if (registered) return;
  registered = true;
  registerPayrollInputSource({
    key: PAYROLL_SOURCE_KEY,
    label: PAYROLL_SOURCE_LABEL,
    async load(s, { run, people }) {
      const out = new Map<string, PayrollInputItem[]>();
      if (run.kind !== 'regular') return out;
      const personIds = people.filter((x) => !x.afterExit).map((x) => x.personId);
      const due = await dueInstalments(trustedSession(s), run, personIds, false);
      for (const { inst, loan } of due) {
        const items = out.get(loan.personId) ?? [];
        items.push({
          code: instalmentCode(inst.id),
          label: `${loan.kind === 'advance' ? 'Salary advance' : 'Loan'} ${loan.serial}, instalment ${inst.no} of ${loan.instalmentCount}`,
          kind: 'recovery',
          amount: inst.amountPaise,
          recoveryType: RECOVERY_TYPE,
        });
        out.set(loan.personId, items);
      }
      return out;
    },
  });
  registerRunLockedHook(onLocked);
}
