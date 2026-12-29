import { ConflictError, type ScopedSession } from '@solarhr/core';

/*
 * WP-39: checks other modules put in front of a payment after exit. Each says which of the given
 * people are not paid after exit, and why: `not_through_payroll` (decided: the dues of someone who
 * has died go to a nominee or heirs outside payroll, never to the person's own account under their
 * PAN) or `settlement_unpaid` (an approved final settlement not yet paid: it is paid by a run of the
 * month they left, where its levies are worked out, never as one-off items after exit).
 * Payroll imports no such module: each registers itself (settlements from its final settlements,
 * offboarding from its exit cases). Every registered check is asked and every finding stands. With
 * none registered nothing is paid after exit, and a process names at start-up the checks it relies
 * on (`requireFormerPaymentChecks`), so one that lost an import refuses to start. Payroll words a
 * death without the reason; `told` says whether the asking person may see why (the settlement or
 * the exit case it comes from is theirs to read), for screens that may say so.
 */

export interface FormerPerson {
  personId: string;
  employmentId: string;
}

export type FormerPaymentReason = 'not_through_payroll' | 'settlement_unpaid';

/** Why no pay run can be made for the month an unpaid settlement waits on. */
export interface NoPayRun {
  /** `YYYY-MM` of the month the person left. */
  month: string;
  why: 'group_inactive' | 'no_settings' | 'no_pay_group';
}

export interface FormerPaymentFinding {
  /** With `settlement_unpaid`: the run it waits for cannot be made until the setup is fixed. */
  noPayRun?: NoPayRun;
  reason: FormerPaymentReason;
  /** The asking session may read the record the reason comes from. */
  told: boolean;
  /**
   * The person may be paid after exit after all, but these input sources' lines only: anything else
   * for them is refused with the reason.
   */
  only?: readonly string[];
  /** With `only`: money is due from them under the record the reason comes from. */
  moneyDue?: boolean;
}

/** The people of `people` who are not paid after exit, by person id, with the reason. */
export type FormerPaymentCheck = (
  s: ScopedSession,
  people: readonly FormerPerson[],
) => Promise<ReadonlyMap<string, FormerPaymentFinding>>;

const checks = new Map<string, FormerPaymentCheck>();

/** Registers a check under `key` (registering again replaces it); returns how to take it away. */
export function registerFormerPaymentCheck(key: string, check: FormerPaymentCheck): () => void {
  checks.set(key, check);
  return () => {
    if (checks.get(key) === check) checks.delete(key);
  };
}

/** For a process's start-up: stops it when a check it relies on was never registered. */
export function requireFormerPaymentChecks(keys: readonly string[]): void {
  const missing = keys.filter((key) => !checks.has(key));
  if (missing.length > 0)
    throw new Error(`Former-payment checks not registered: ${missing.join(', ')}`);
}

/**
 * The people of `people` not paid after exit, with the reason, by every registered check (a death
 * wins over an unpaid settlement; told when any check that found it may say why). Refuses
 * (`formerCheckMissing`) when no check is registered.
 */
export async function notThroughPayroll(
  s: ScopedSession,
  people: readonly FormerPerson[],
): Promise<Map<string, FormerPaymentFinding>> {
  const out = new Map<string, FormerPaymentFinding>();
  if (people.length === 0) return out;
  if (checks.size === 0) throw new ConflictError('errors.payrollRun.formerCheckMissing');
  for (const check of checks.values())
    for (const [id, found] of await check(s, people)) {
      const had = out.get(id);
      if (!had || (had.reason !== 'not_through_payroll' && found.reason === 'not_through_payroll'))
        out.set(id, { ...found });
      else if (had.reason === found.reason) {
        had.told ||= found.told;
        // The stricter finding stands: allowed lines only where every check allows them.
        if (had.only && found.only) had.only = had.only.filter((k) => found.only!.includes(k));
        else delete had.only;
        if (found.moneyDue) had.moneyDue = true;
        if (found.noPayRun) had.noPayRun = found.noPayRun;
      }
    }
  return out;
}

/**
 * Who among people paid after exit has money owed that this run does not hold, for the run to say
 * why. Registered by the module that keeps what is owed.
 */
export type AfterExitWaiting = (
  s: ScopedSession,
  input: { legalEntityId: string; personIds: readonly string[]; payDate: string },
) => Promise<readonly string[]>;

let waiting: AfterExitWaiting | null = null;

export function registerAfterExitWaiting(source: AfterExitWaiting): void {
  waiting = source;
}

export async function afterExitWaiting(
  s: ScopedSession,
  input: Parameters<AfterExitWaiting>[1],
): Promise<readonly string[]> {
  if (!waiting || input.personIds.length === 0) return [];
  return waiting(s, input);
}
