import type { OpenOvertime } from '@solarhr/core';

/**
 * What a release says when overtime from before the switch is still open (a visitor's, or the
 * story's own that no pay run has paid yet): each thing to finish, so it can be done on the site.
 */
export function stillOpenNote(open: readonly OpenOvertime[]): string {
  const todo = open.map(({ kind, from, to, count }) => {
    const lines = count === 1 ? '1 overtime line' : `${count} overtime lines`;
    return kind === 'undecided'
      ? `approve or reject ${lines} of ${from} to ${to}`
      : `close ${from} to ${to} and lock its pay run (${lines} approved, not paid)`;
  });
  return `overtime stays on until this is finished: ${todo.join('; ')}`;
}
