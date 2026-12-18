import { eq } from '@solarhr/db/orm';
import { payrollRuns, personDetails } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { getOutputSettings } from './cost';

/*
 * Held pay released after a leaver's access has ended: its payslip would reach nobody. The module
 * that closed the sign-in (offboarding) registers how it is opened again, for as long as the
 * setting says from the day the run was paid; payroll imports no such module. It never opens for
 * someone who could not be told: without a personal email on record nothing changes, and the run's
 * check `release_reaches_no_one` has said so before.
 */

export interface ReopenAccessInput {
  personId: string;
  /** The run that released the pay: the reopening is recorded against it. */
  runId: string;
  /** Last day of the access. */
  until: string;
}

/** Opens a closed sign-in again; null when there was nothing to open or it may not be opened. */
export type ReopenAccess = (
  s: ScopedSession,
  input: ReopenAccessInput,
) => Promise<{ userId: string } | null>;

let reopen: ReopenAccess | null = null;

/** Registers who opens a leaver's sign-in (registering again replaces it); returns how to undo it. */
export function registerReleaseAccess(open: ReopenAccess): () => void {
  reopen = open;
  return () => {
    if (reopen === open) reopen = null;
  };
}

const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Opens the sign-in for one released slip and says where to write and until when; null otherwise. */
export async function reopenForRelease(
  s: ScopedSession,
  slip: { personId: string; runId: string },
): Promise<{ userId: string; email: string; until: string } | null> {
  if (!reopen) return null;
  const [details] = await s.tx
    .select({ email: personDetails.personalEmail })
    .from(personDetails)
    .where(eq(personDetails.personId, slip.personId));
  const email = details?.email?.trim();
  if (!email) return null;
  const [run] = await s.tx
    .select({ paidOn: payrollRuns.paidOn })
    .from(payrollRuns)
    .where(eq(payrollRuns.id, slip.runId));
  if (!run?.paidOn) return null;
  const { releaseAccessDays } = await getOutputSettings(s);
  const until = addDays(run.paidOn, releaseAccessDays);
  const opened = await reopen(s, { personId: slip.personId, runId: slip.runId, until });
  return opened ? { userId: opened.userId, email, until } : null;
}
