/*
 * Who will be able to read a matter, worked out before it is submitted and shown to the person by
 * name. The database enforces the same rule on every row (`conf_is_reader`); this is the preview.
 */

export type MemberRole = 'presiding' | 'member' | 'external';

export interface RosterMember {
  userId: string;
  name: string;
  role: MemberRole;
  joinedAt: string;
}

export type ExclusionReason = 'named' | 'manager' | 'self' | 'other';

export interface ReaderPreview {
  readers: RosterMember[];
  excluded: (RosterMember & { reason: ExclusionReason })[];
  /** The presiding member is named in the matter: the rest of the committee has it, and it is flagged. */
  presidingNamed: boolean;
  /** Whoever holds the presiding member's powers for this matter (the presiding member, or the longest-serving reader). */
  actingPresiding: RosterMember | null;
}

/**
 * Splits the roster into those who may read and those excluded: the person raising the matter,
 * anyone named in it, and their reporting manager when the matter is about the manager.
 */
export function partitionReaders(
  members: readonly RosterMember[],
  exclusions: ReadonlyMap<string, ExclusionReason>,
): ReaderPreview {
  const readers: RosterMember[] = [];
  const excluded: ReaderPreview['excluded'] = [];
  for (const member of members) {
    const reason = exclusions.get(member.userId);
    if (reason) excluded.push({ ...member, reason });
    else readers.push(member);
  }
  const presiding = members.find((m) => m.role === 'presiding') ?? null;
  const presidingNamed = presiding !== null && exclusions.has(presiding.userId);
  const byJoined = [...readers].sort(
    (a, b) => a.joinedAt.localeCompare(b.joinedAt) || a.userId.localeCompare(b.userId),
  );
  const acting = presidingNamed || !presiding ? (byJoined[0] ?? null) : presiding;
  return { readers, excluded, presidingNamed, actingPresiding: acting };
}
