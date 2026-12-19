import { eq } from '@solarhr/db/orm';
import { personDetails } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { getOutputSettings } from './cost';

/*
 * Held pay released to someone who has left: its payslip must still reach them. The module that
 * keeps a leaver's sign-in (offboarding) registers how it stays open for the setting's number of
 * days from the day the slip is there to read; payroll imports no such module. A closed sign-in
 * opens again, one that would close sooner stays open until then. A closed one never opens for
 * someone who could not be told: without a personal email on record it stays closed, and the run's
 * check `release_reaches_no_one` has said so before.
 */

export interface KeepAccessInput {
  personId: string;
  /** The run that released the pay: the change is recorded against it. */
  runId: string;
  /** Days of access from today, at least. */
  days: number;
  /** Whether a closed sign-in may be opened: only when the person can be told. */
  mayOpen: boolean;
}

/**
 * Opens a closed sign-in again or lets an open one last longer; says until when. Null when nothing
 * was changed: there was no need, or it may not be.
 */
export type KeepAccess = (
  s: ScopedSession,
  input: KeepAccessInput,
) => Promise<{ userId: string; until: string } | null>;

let keep: KeepAccess | null = null;

/** Registers who keeps a leaver's sign-in (registering again replaces it); returns how to undo it. */
export function registerReleaseAccess(fn: KeepAccess): () => void {
  keep = fn;
  return () => {
    if (keep === fn) keep = null;
  };
}

/**
 * For one released slip that has just become readable: the sign-in it needs, and where to write and
 * until when. Null when nothing changed, or when nobody can be written to.
 */
export async function keepAccessForRelease(
  s: ScopedSession,
  slip: { personId: string; runId: string },
): Promise<{ userId: string; email: string; until: string } | null> {
  if (!keep) return null;
  const [details] = await s.tx
    .select({ email: personDetails.personalEmail })
    .from(personDetails)
    .where(eq(personDetails.personId, slip.personId));
  const email = details?.email?.trim();
  const { releaseAccessDays } = await getOutputSettings(s);
  const kept = await keep(s, {
    personId: slip.personId,
    runId: slip.runId,
    days: releaseAccessDays,
    mayOpen: Boolean(email),
  });
  return kept && email ? { ...kept, email } : null;
}
