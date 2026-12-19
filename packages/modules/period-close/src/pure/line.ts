/*
 * The verification line, read from seats. Everyone in a period is confirmed by the nearest filled
 * seat above them whose holder can sign in and may confirm a team (a vacant seat, or one whose
 * holder has no login or no verify permission, is passed over to the next seat up). People with
 * nobody above them fall to HR. Each manager's direct reports form a group; a group's own
 * confirmer is the manager's confirmer, so the groups form a tree that ends at the HR group. A
 * manager confirms their group only after the groups below have been confirmed ("in turn").
 */

export const HR_GROUP = 'hr';

export interface LineSeat {
  positionId: string;
  reportsToPositionId: string | null;
  /** The person in the seat, or null when it is vacant. */
  holderPersonId: string | null;
  /** The holder has a login to sign in with and may confirm a team (`period.verify.team`). */
  holderCanSignIn: boolean;
}

export interface LinePerson {
  personId: string;
  /** The seat the person holds (or held) in the period; null when it is unknown. */
  positionId: string | null;
}

export interface LineGroup {
  /** The manager's person id, or `hr`. */
  key: string;
  managerPersonId: string | null;
  /** The group whose manager confirms this manager's own days; null for the HR group. */
  parentKey: string | null;
  /** The people this manager confirms, in the order given. */
  members: string[];
  /** Groups whose managers are confirmed by this group's manager (the level below). */
  childKeys: string[];
}

export interface Line {
  groups: LineGroup[];
  /** Group key by person id. */
  groupOf: Record<string, string>;
}

/** The person who confirms a seat's holder: the first signing-in holder above, passing over vacant seats. */
export function confirmerOfSeat(
  seats: ReadonlyMap<string, LineSeat>,
  positionId: string | null,
  exclude: string | null = null,
): string | null {
  if (!positionId) return null;
  const seen = new Set<string>([positionId]);
  let cursor = seats.get(positionId)?.reportsToPositionId ?? null;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const seat = seats.get(cursor);
    if (!seat) return null;
    if (seat.holderPersonId && seat.holderCanSignIn && seat.holderPersonId !== exclude)
      return seat.holderPersonId;
    cursor = seat.reportsToPositionId;
  }
  return null;
}

export function buildLine(seatList: readonly LineSeat[], persons: readonly LinePerson[]): Line {
  const seats = new Map(seatList.map((s) => [s.positionId, s]));
  const seatOfPerson = new Map<string, string>();
  for (const seat of seatList)
    if (seat.holderPersonId) seatOfPerson.set(seat.holderPersonId, seat.positionId);

  const groups = new Map<string, LineGroup>();
  const group = (key: string, managerPersonId: string | null): LineGroup => {
    let g = groups.get(key);
    if (!g) {
      g = { key, managerPersonId, parentKey: null, members: [], childKeys: [] };
      groups.set(key, g);
    }
    return g;
  };
  const groupOf: Record<string, string> = {};
  for (const person of persons) {
    const manager = confirmerOfSeat(seats, person.positionId, person.personId);
    const key = manager ?? HR_GROUP;
    group(key, manager).members.push(person.personId);
    groupOf[person.personId] = key;
  }
  // Each manager's own confirmer decides the parent group.
  for (const g of groups.values()) {
    if (g.key === HR_GROUP) continue;
    const seat = seatOfPerson.get(g.managerPersonId!) ?? null;
    const above = confirmerOfSeat(seats, seat, g.managerPersonId);
    g.parentKey = above ?? HR_GROUP;
  }
  // Make sure the parents exist (an upper manager with no direct reports among the people still appears).
  for (const g of [...groups.values()]) {
    let parent = g.parentKey;
    const seen = new Set<string>([g.key]);
    while (parent && !groups.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      if (parent === HR_GROUP) {
        group(HR_GROUP, null);
        break;
      }
      const created = group(parent, parent);
      const seat = seatOfPerson.get(parent) ?? null;
      created.parentKey = confirmerOfSeat(seats, seat, parent) ?? HR_GROUP;
      parent = created.parentKey;
    }
  }
  for (const g of groups.values()) {
    if (g.parentKey) groups.get(g.parentKey)?.childKeys.push(g.key);
  }
  // Break a cycle (a reporting loop): a group never sits below one of its own descendants.
  for (const g of groups.values()) {
    const seen = new Set<string>([g.key]);
    let cursor = g.parentKey;
    while (cursor) {
      if (seen.has(cursor)) {
        const loop = groups.get(cursor);
        if (loop) loop.childKeys = loop.childKeys.filter((k) => k !== g.key);
        g.parentKey = HR_GROUP;
        groups.get(HR_GROUP)?.childKeys.push(g.key);
        break;
      }
      seen.add(cursor);
      cursor = groups.get(cursor)?.parentKey ?? null;
    }
  }
  const ordered = [...groups.values()].sort(
    (a, b) => depth(groups, a) - depth(groups, b) || a.key.localeCompare(b.key),
  );
  return { groups: ordered, groupOf };
}

function depth(groups: ReadonlyMap<string, LineGroup>, g: LineGroup): number {
  let n = 0;
  const seen = new Set<string>([g.key]);
  let cursor = g.parentKey;
  while (cursor && !seen.has(cursor) && n < 100) {
    seen.add(cursor);
    n += 1;
    cursor = groups.get(cursor)?.parentKey ?? null;
  }
  return n;
}

/** The state of one group for the whole-line view. */
export type GroupState = 'confirmed' | 'partial' | 'waiting' | 'ready' | 'empty';

export interface GroupProgress {
  key: string;
  state: GroupState;
  /** Members confirmed and not stale. */
  confirmed: number;
  /** Members never confirmed. */
  unconfirmed: number;
  /** Members whose confirmation went stale. */
  stale: number;
  total: number;
  /** Child groups that are not confirmed yet: what this group waits for. */
  blockedBy: string[];
}

/**
 * Where each group stands. `confirmed`: everyone confirmed. `ready`: the group may be signed now
 * (everything below is done). `waiting`: it cannot be signed yet because a group below is not
 * confirmed. `partial`: some members confirmed, some not, and it is also waiting or ready depending
 * on the groups below (reported as `partial` when at least one member is confirmed).
 */
export function groupProgress(
  line: Line,
  memberState: (personId: string) => 'confirmed' | 'stale' | 'unconfirmed',
): Map<string, GroupProgress> {
  const result = new Map<string, GroupProgress>();
  const byKey = new Map(line.groups.map((g) => [g.key, g]));
  const compute = (key: string, trail: Set<string>): GroupProgress => {
    const done = result.get(key);
    if (done) return done;
    const g = byKey.get(key)!;
    let confirmed = 0;
    let stale = 0;
    let unconfirmed = 0;
    for (const member of g.members) {
      const state = memberState(member);
      if (state === 'confirmed') confirmed += 1;
      else if (state === 'stale') stale += 1;
      else unconfirmed += 1;
    }
    const blockedBy: string[] = [];
    for (const child of g.childKeys) {
      if (trail.has(child)) continue;
      const progress = compute(child, new Set([...trail, key]));
      if (progress.state !== 'confirmed' && progress.state !== 'empty') blockedBy.push(child);
    }
    const total = g.members.length;
    let state: GroupState;
    if (total === 0) state = blockedBy.length === 0 ? 'empty' : 'waiting';
    else if (confirmed === total) state = 'confirmed';
    else if (blockedBy.length > 0) state = 'waiting';
    else if (confirmed > 0) state = 'partial';
    else state = 'ready';
    const progress: GroupProgress = { key, state, confirmed, stale, unconfirmed, total, blockedBy };
    result.set(key, progress);
    return progress;
  };
  for (const g of line.groups) compute(g.key, new Set());
  return result;
}
