import { DomainError } from '@solarhr/core';

/** The code of an error for a log or a run record: a translation key or a class name, never text. */
export function codeOf(error: unknown): string {
  if (error instanceof DomainError) return error.code;
  const pg = (error as { code?: unknown; cause?: { code?: unknown } } | null) ?? null;
  const code = pg?.code ?? pg?.cause?.code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) return `database.${code}`;
  return error instanceof Error ? `unexpected.${error.name}` : 'unexpected';
}
