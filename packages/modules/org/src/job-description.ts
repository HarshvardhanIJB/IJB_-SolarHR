import { and, desc, eq } from '@solarhr/db/orm';
import { positionDescriptions, positions } from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { orgPermissions as p } from './permissions';
import { positionsResource } from './resources';
import { loadNodes } from './structure';
import { assertDate, orgToday } from './util';

/*
 * Roles and responsibilities per position (ORG-09). Each save is a new version; versions are never
 * edited or deleted (the database rejects it), so the history is the record.
 */

export interface JobDescriptionVersion {
  id: string;
  version: number;
  summary: string;
  responsibilities: string[];
  requirements: string | null;
  effectiveFrom: string;
  createdBy: string | null;
  createdAt: string;
}

const toVersion = (row: typeof positionDescriptions.$inferSelect): JobDescriptionVersion => ({
  id: row.id,
  version: row.version,
  summary: row.summary,
  responsibilities: row.responsibilities,
  requirements: row.requirements,
  effectiveFrom: row.effectiveFrom,
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
});

async function assertVisible(s: ScopedSession, positionId: string, permission: string) {
  const scope = await s.where(positionsResource, permission);
  const asOf = await orgToday(s.tx, s.actor.orgId);
  const [node] = await loadNodes(
    s.tx,
    s.actor.orgId,
    asOf,
    and(scope, eq(positions.id, positionId)),
  );
  if (node) return;
  // A seat whose first version starts later has no version today; still readable by scope.
  const rows = await s.tx
    .select({ id: positions.id })
    .from(positions)
    .where(and(eq(positions.orgId, s.actor.orgId), eq(positions.id, positionId)));
  if (rows.length === 0) throw new NotFoundError();
  throw new NotFoundError();
}

/** Current job description and its history (newest first). */
export async function getJobDescription(
  s: ScopedSession,
  positionId: string,
): Promise<{ current: JobDescriptionVersion | null; history: JobDescriptionVersion[] }> {
  await assertVisible(s, positionId, p['org.position.read']);
  const rows = await s.tx
    .select()
    .from(positionDescriptions)
    .where(
      and(
        eq(positionDescriptions.orgId, s.actor.orgId),
        eq(positionDescriptions.positionId, positionId),
      ),
    )
    .orderBy(desc(positionDescriptions.version));
  const history = rows.map(toVersion);
  return { current: history[0] ?? null, history };
}

export async function saveJobDescription(
  s: ScopedSession,
  positionId: string,
  input: {
    summary: string;
    responsibilities: string[];
    requirements?: string | null;
    effectiveFrom?: string;
  },
): Promise<JobDescriptionVersion> {
  await assertVisible(s, positionId, p['org.position.manage']);
  const summary = input.summary.trim();
  if (!summary || summary.length > 2000) throw new ValidationError('errors.org.badDescription');
  const responsibilities = input.responsibilities.map((line) => line.trim()).filter(Boolean);
  if (responsibilities.length > 60 || responsibilities.some((line) => line.length > 500)) {
    throw new ValidationError('errors.org.badDescription');
  }
  const effectiveFrom = assertDate(input.effectiveFrom ?? (await orgToday(s.tx, s.actor.orgId)));
  // Serialise version numbers per seat.
  await s.tx
    .select({ id: positions.id })
    .from(positions)
    .where(eq(positions.id, positionId))
    .for('update');
  const [latest] = await s.tx
    .select({ version: positionDescriptions.version })
    .from(positionDescriptions)
    .where(
      and(
        eq(positionDescriptions.orgId, s.actor.orgId),
        eq(positionDescriptions.positionId, positionId),
      ),
    )
    .orderBy(desc(positionDescriptions.version))
    .limit(1);
  const [row] = await s.tx
    .insert(positionDescriptions)
    .values({
      orgId: s.actor.orgId,
      positionId,
      version: (latest?.version ?? 0) + 1,
      summary,
      responsibilities,
      requirements: input.requirements?.trim() || null,
      effectiveFrom,
      createdBy: s.actor.userId,
    })
    .returning();
  await s.audit({
    action: 'org.position.description.save',
    entityType: 'org.position',
    entityId: positionId,
    after: { version: row!.version, effectiveFrom, responsibilities: responsibilities.length },
  });
  return toVersion(row!);
}
