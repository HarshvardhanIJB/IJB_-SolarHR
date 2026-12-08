import { ConflictError } from '@solarhr/core';

/**
 * For `.catch`: two requests that pass the same check at once are told apart by a unique index;
 * the one that loses gets the same words as the check, not the database's.
 */
export const uniqueAs =
  (constraint: string, code: string) =>
  (error: unknown): never => {
    // The query layer wraps the driver's error as its cause.
    const cause = ((error as { cause?: unknown }).cause ?? error) as {
      code?: string;
      constraint?: string;
    };
    if (cause.code === '23505' && cause.constraint === constraint) throw new ConflictError(code);
    throw error;
  };
