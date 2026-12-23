import { and, eq } from '@solarhr/db/orm';
import { committeeChanges, committeeMembers, committees, users, type Database } from '@solarhr/db';
import { sql } from '@solarhr/db/orm';

/**
 * Puts a user on a committee the way the database wants it: proposed in one user's name, decided in
 * another's (each said through `app.user_id`, as a signed-in session does), the member joining when
 * the change is applied. For seeds and tests that need a committee without walking the approval engine.
 */
export async function seatCommitteeMember(
  db: Database,
  input: {
    orgId: string;
    kind: 'grievance' | 'posh';
    userId: string;
    role: 'presiding' | 'member' | 'external';
    proposedBy: string;
    decidedBy: string;
    reason?: string;
  },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [committee] = await tx
      .select({ id: committees.id })
      .from(committees)
      .where(and(eq(committees.orgId, input.orgId), eq(committees.kind, input.kind)));
    if (!committee) throw new Error(`The ${input.kind} committee is not set up.`);
    const [already] = await tx
      .select({ id: committeeMembers.id })
      .from(committeeMembers)
      .where(
        and(
          eq(committeeMembers.committeeId, committee.id),
          eq(committeeMembers.userId, input.userId),
        ),
      );
    if (already) return false;
    await tx.execute(sql`select set_config('app.user_id', ${input.proposedBy}, true)`);
    const [change] = await tx
      .insert(committeeChanges)
      .values({
        orgId: input.orgId,
        committeeId: committee.id,
        kind: 'add',
        userId: input.userId,
        memberRole: input.role,
        reason: input.reason ?? 'Seated by a seed or a test',
        proposedBy: input.proposedBy,
      })
      .returning({ id: committeeChanges.id });
    await tx.execute(sql`select set_config('app.user_id', ${input.decidedBy}, true)`);
    await tx
      .update(committeeChanges)
      .set({ status: 'approved', decidedBy: input.decidedBy, decidedAt: sql`now()` })
      .where(eq(committeeChanges.id, change!.id));
    await tx.insert(committeeMembers).values({
      orgId: input.orgId,
      committeeId: committee.id,
      userId: input.userId,
      role: input.role,
      changeId: change!.id,
    });
    return true;
  });
}

/**
 * The demo organisation's committees, with invented members (a small company's committees share
 * people): added the way a real change is, one login proposing and another deciding. Idempotent.
 * The seed seats the grievance committee only (the browser tests of the help desk seat their own
 * Internal Committee); the demo story seats both. Returns how many members were added.
 */
export async function seatDemoCommittees(
  db: Database,
  orgId: string,
  kinds: readonly ('grievance' | 'posh')[] = ['grievance'],
): Promise<number> {
  const byEmail = async (key: string) => {
    const [u] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.orgId, orgId), eq(users.email, `${key}@demo.solarhr.test`)));
    return u?.id ?? null;
  };
  const admin = await byEmail('admin');
  const hradmin = await byEmail('hradmin');
  if (!admin || !hradmin) return 0;
  let added = 0;
  for (const kind of kinds) {
    for (const [key, role] of [
      ['director', 'presiding'],
      ['manager', 'member'],
    ] as const) {
      const user = await byEmail(key);
      if (!user) continue;
      const seated = await seatCommitteeMember(db, {
        orgId,
        kind,
        userId: user,
        role,
        proposedBy: admin,
        decidedBy: hradmin,
        reason: 'Demo committee',
      });
      if (seated) added += 1;
    }
  }
  return added;
}
