import {
  ConflictError,
  getEnv,
  getFieldCipher,
  isSetupOpen,
  runSetup,
  setupCodeMatches,
  validateSetupInput,
  type SetupInput,
} from '@solarhr/core';
import { referenceModules } from '@solarhr/module-demo/reference-modules';
import { getDb } from '../server/db';

/*
 * The setup screen of a real site (/setup): open only while the database holds no organisation,
 * person or login, only in a deployment with SETUP_CODE set and demo mode off. Otherwise the page and
 * its API answer "not found", like any unknown address. The code is compared in constant time and
 * wrong codes are limited; neither the code nor anything typed is ever logged.
 */

/** True when /setup should exist right now. */
export async function setupAvailable(): Promise<boolean> {
  const env = getEnv();
  if (!env.SETUP_CODE || env.DEMO_MODE) return false;
  return isSetupOpen(getDb().db, { demoMode: env.DEMO_MODE });
}

const WINDOW_MS = 15 * 60_000;
const MAX_WRONG_CODES = 10;
let wrong: number[] = [];

/** Wrong codes in the last 15 minutes, across all callers: past ten, every attempt waits. */
export function setupAttemptAllowed(now = Date.now()): boolean {
  wrong = wrong.filter((at) => at > now - WINDOW_MS);
  return wrong.length < MAX_WRONG_CODES;
}

export function noteWrongSetupCode(now = Date.now()): void {
  wrong.push(now);
}

/** Test hook. */
export function resetSetupAttempts(): void {
  wrong = [];
}

export type SetupOutcome =
  | { status: 'not-found' }
  | { status: 'rate-limited' }
  | { status: 'wrong-code' }
  | { status: 'invalid'; errors: Record<string, string> }
  | { status: 'done' };

/** Checks the code and the form, then runs the whole setup (one transaction). */
export async function submitSetup(code: string, input: SetupInput): Promise<SetupOutcome> {
  const env = getEnv();
  if (!(await setupAvailable())) return { status: 'not-found' };
  if (!setupAttemptAllowed()) return { status: 'rate-limited' };
  if (!setupCodeMatches(code, env.SETUP_CODE)) {
    noteWrongSetupCode();
    return { status: 'wrong-code' };
  }
  const errors = validateSetupInput(input);
  if (Object.keys(errors).length > 0) return { status: 'invalid', errors };
  try {
    await runSetup(getDb().db, input, {
      slug: env.AUTH_ORG_SLUG,
      cipher: getFieldCipher(),
      modules: referenceModules(),
      demoMode: env.DEMO_MODE,
    });
  } catch (error) {
    // Someone else finished setup a moment earlier: from now on the page does not exist.
    if (error instanceof ConflictError) return { status: 'not-found' };
    throw error;
  }
  return { status: 'done' };
}
