import type { ExitAccessProblem, ExitAccessRecord } from '@solarhr/db';

/*
 * What an exit keeps about the login it changed. A later step adds to it: it is never written over
 * with what that step did alone, which after a first success is nothing at all.
 */

const emptyRecord = (): ExitAccessRecord => ({
  ended: [],
  removed: [],
  former: null,
  disabled: false,
});

export function mergeAccessRecord(
  kept: ExitAccessRecord | null,
  done: ExitAccessRecord,
): ExitAccessRecord {
  const before = kept ?? emptyRecord();
  const ended = before.ended.map((old) => {
    // The first end it had is the one to give back; the latest end the exit set is the one to match.
    const again = done.ended.find((x) => x.id === old.id);
    return again ? { ...old, endedOn: again.endedOn } : old;
  });
  return {
    ended: [...ended, ...done.ended.filter((x) => !ended.some((old) => old.id === x.id))],
    removed: [
      ...before.removed,
      ...done.removed.filter((x) => !before.removed.some((old) => old.id === x.id)),
    ],
    former: done.former ?? before.former,
    disabled: before.disabled || done.disabled,
  };
}

/** Problems the daily job tries again by itself, and which need a person to look. */
export const ACCESS_RETRY: readonly ExitAccessProblem[] = [
  'not_changed',
  'only_administrator',
  'former_access',
];
export const ACCESS_NEEDS_ACTION: readonly ExitAccessProblem[] = [...ACCESS_RETRY, 'not_closed'];
