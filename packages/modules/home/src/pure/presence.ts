/*
 * Who is in today, from attendance's own day records. A person's state is the day's status plus
 * its flags; "not yet" is the day engine's own flag for a working day with no punch so far.
 * Pure: the team service feeds it the cells of `teamGrid`.
 */

export const PRESENCE_STATES = [
  'in',
  'wfh',
  'on_duty',
  'half_day',
  'on_leave',
  'not_yet',
  'absent',
  'off',
  'unknown',
] as const;
export type Presence = (typeof PRESENCE_STATES)[number];

export interface DayCell {
  status: string;
  flags: readonly string[];
}

export function presenceOf(cell: DayCell | null | undefined): Presence {
  if (!cell) return 'unknown';
  if (cell.flags.includes('not_in_yet')) return 'not_yet';
  switch (cell.status) {
    case 'present':
      return 'in';
    case 'work_from_home':
      return 'wfh';
    case 'on_duty':
      return 'on_duty';
    case 'half_day':
      return 'half_day';
    case 'on_leave':
      return 'on_leave';
    case 'absent':
      return 'absent';
    case 'weekly_off':
    case 'holiday':
      return 'off';
    default:
      return 'unknown';
  }
}

/** The order people appear in: those at work first, then the ones to look at, then the rest. */
const DISPLAY_ORDER: readonly Presence[] = [
  'in',
  'wfh',
  'on_duty',
  'half_day',
  'not_yet',
  'absent',
  'on_leave',
  'off',
  'unknown',
];

export function sortByPresence<T extends { presence: Presence; name: string }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort(
    (a, b) =>
      DISPLAY_ORDER.indexOf(a.presence) - DISPLAY_ORDER.indexOf(b.presence) ||
      a.name.localeCompare(b.name),
  );
}

export interface PresenceCounts {
  in: number;
  onLeave: number;
  absent: number;
  notYet: number;
  off: number;
  total: number;
}

/** In covers working from home, on duty and half days (they are at work); unknown counts as nothing. */
export function countPresence(states: readonly Presence[]): PresenceCounts {
  const counts: PresenceCounts = {
    in: 0,
    onLeave: 0,
    absent: 0,
    notYet: 0,
    off: 0,
    total: states.length,
  };
  for (const state of states) {
    if (state === 'in' || state === 'wfh' || state === 'on_duty' || state === 'half_day')
      counts.in += 1;
    else if (state === 'on_leave') counts.onLeave += 1;
    else if (state === 'absent') counts.absent += 1;
    else if (state === 'not_yet') counts.notYet += 1;
    else if (state === 'off') counts.off += 1;
  }
  return counts;
}
