import { DomainError, ValidationError } from '@solarhr/core';

/**
 * Words the notification guard would refuse when sending, found when the rule is saved or tried.
 * `phrase` is the offending text with sample values in it, so the author sees what to change.
 */
export class BlockedTextError extends ValidationError {
  constructor(readonly phrase: string) {
    super('errors.automation.blockedText', 'A rule’s words would be refused when sent');
  }
}

/** The code of an error for a log or a run record: a translation key or a class name, never text. */
export function codeOf(error: unknown): string {
  if (error instanceof DomainError) return error.code;
  const pg = (error as { code?: unknown; cause?: { code?: unknown } } | null) ?? null;
  const code = pg?.code ?? pg?.cause?.code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `database.${code}`;
  return error instanceof Error ? `unexpected.${error.name}` : 'unexpected';
}

/** Database error classes that pass: connection, deadlock, serialisation, resources, shutdown. */
const PASSING_CLASSES = new Set(['08', '40', '53', '55', '57', '58']);
const PASSING_SOCKETS = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE']);

/**
 * A fault that will likely be gone next time. An action that fails on one is not recorded as
 * failed: its whole firing is undone and tried again at the next check.
 */
export function isPassing(error: unknown): boolean {
  if (error instanceof DomainError) return false;
  const found = error as { code?: unknown; cause?: { code?: unknown }; message?: unknown } | null;
  const code = found?.code ?? found?.cause?.code;
  if (typeof code === 'string') {
    if (PASSING_SOCKETS.has(code)) return true;
    if (/^[0-9A-Z]{5}$/.test(code)) return PASSING_CLASSES.has(code.slice(0, 2));
  }
  return /connection (terminated|closed)|timeout exceeded/i.test(String(found?.message ?? ''));
}
