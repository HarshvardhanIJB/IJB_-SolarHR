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

const SETUP_CLOSED = new Set(['errors.setup.done', 'errors.setup.demo']);

const WINDOW_MS = 15 * 60_000;
const MAX_WRONG_CODES = 10;
let wrong: number[] = [];

/** Wrong codes in the last 15 minutes, across all callers: past ten, a wrong code waits. */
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

/**
 * The code first: the right code always passes; only wrong codes are counted, and past ten in 15
 * minutes a wrong code is answered "wait", so nobody can lock the owner out by guessing.
 */
export function checkSetupCode(
  code: string,
  configured: string | undefined,
  now = Date.now(),
): 'ok' | 'wrong-code' | 'rate-limited' {
  if (setupCodeMatches(code, configured)) return 'ok';
  if (!setupAttemptAllowed(now)) return 'rate-limited';
  noteWrongSetupCode(now);
  return 'wrong-code';
}

/** The log line of a failed setup: the error's code only, never its message or parameters. */
export function setupFailureLine(error: unknown): string {
  const raw = (error as { code?: unknown; cause?: { code?: unknown } }).code;
  const code =
    typeof raw === 'string' ? raw : (error as { cause?: { code?: unknown } }).cause?.code;
  const shown = typeof code === 'string' && /^[\w.]{1,64}$/.test(code) ? code : 'error';
  return `[setup] failed (${shown}); nothing was created`;
}

export type SetupOutcome =
  | { status: 'not-found' }
  | { status: 'rate-limited' }
  | { status: 'wrong-code' }
  | { status: 'invalid'; errors: Record<string, string> }
  | { status: 'failed' }
  | { status: 'done' };

/** Checks the code and the form, then runs the whole setup (one transaction). */
export async function submitSetup(code: string, input: SetupInput): Promise<SetupOutcome> {
  const env = getEnv();
  if (!(await setupAvailable())) return { status: 'not-found' };
  const checked = checkSetupCode(code, env.SETUP_CODE);
  if (checked !== 'ok') return { status: checked };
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
    // Someone else finished setup a moment earlier, or demo mode: from now on the page does not exist.
    if (error instanceof ConflictError && SETUP_CLOSED.has(error.code))
      return { status: 'not-found' };
    // Anything else changed nothing (one transaction). Only the error's code reaches the log: a
    // database error carries the query's parameters (the sealed PAN, the password hash).
    console.error(setupFailureLine(error));
    return { status: 'failed' };
  }
  return { status: 'done' };
}
