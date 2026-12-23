import { and, eq } from '@solarhr/db/orm';
import { committeeChanges, committeeMembers, committees, type Database } from '@solarhr/db';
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
