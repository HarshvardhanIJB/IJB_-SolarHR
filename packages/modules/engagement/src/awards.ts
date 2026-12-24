import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, engagementAwardTypes, engagementAwards } from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  submitForApproval,
  type ScopedSession,
} from '@solarhr/core';
import { z } from 'zod';
import {
  holdsOrgWide,
  me,
  meOrNull,
  orgToday,
  peopleOn,
  personNames,
  requirePermission,
} from './context';

/*
 * Awards: a colleague is nominated, the approval engine decides (never the nominator, never the
 * nominee), and an approved award is announced on the feed. An award carries no money and nothing
 * here pays anyone; money would be an incentive of its own.
 */

export const AWARD_ENTITY = 'engagement.award';

export const nominateInput = z.strictObject({
  typeId: z.uuid(),
  personId: z.uuid(),
  citation: z.string().trim().min(3).max(500),
});

export async function nominate(
  s: ScopedSession,
  raw: z.input<typeof nominateInput>,
): Promise<{ id: string }> {
  requirePermission(s.actor, 'engagement.award.nominate');
  const parsed = nominateInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.nomination');
  const input = parsed.data;
  const userId = s.actor.userId;
  if (!userId) throw new ValidationError('errors.engagement.nomination');
  const everyone = await peopleOn(s, await orgToday(s));
  const own = await meOrNull(s, everyone);
  if (own && own.personId === input.personId) {
    throw new ConflictError('errors.engagement.nominateSelf');
  }
  const nominee = everyone.get(input.personId);
  if (!nominee) throw new NotFoundError();
  const [type] = await s.tx
    .select()
    .from(engagementAwardTypes)
    .where(
      and(
        eq(engagementAwardTypes.orgId, s.actor.orgId),
        eq(engagementAwardTypes.id, input.typeId),
        eq(engagementAwardTypes.active, true),
      ),
    );
  if (!type) throw new ValidationError('errors.engagement.nomination');
  const [row] = await s.tx
    .insert(engagementAwards)
    .values({
      orgId: s.actor.orgId,
      ...input,
      nominatorPersonId: own?.personId ?? null,
      createdBy: userId,
    })
    .returning({ id: engagementAwards.id });
  await s.audit({
    action: 'engagement.award.nominate',
    entityType: AWARD_ENTITY,
    entityId: row!.id,
    after: { typeId: input.typeId, personId: input.personId, status: 'pending' },
  });
  await submitForApproval(s, {
    entityType: AWARD_ENTITY,
    entityId: row!.id,
    makerId: userId,
    title: `${type.name} for ${nominee.name}`.slice(0, 200),
    facts: {
      subjectId: nominee.personId,
      departmentId: nominee.departmentId,
      ...(nominee.legalEntityId ? { legalEntityId: nominee.legalEntityId } : {}),
    },
  });
  return row!;
}

export interface Nomination {
  id: string;
  type: string;
  personId: string;
  personName: string;
  nominatedBy: string;
  citation: string;
  status: string;
  announcedOn: string | null;
  /** The approval request, for whoever may decide or withdraw it. */
  requestId: string | null;
}

/**
 * Nominations: HR sees all; everyone else their own. A nominee never sees a pending or refused one
 * about themself (an announced award is on the feed).
 */
export async function listNominations(s: ScopedSession): Promise<Nomination[]> {
  requirePermission(s.actor, 'engagement.award.nominate');
  const desk = holdsOrgWide(s.actor, 'engagement.award.manage');
  const everyone = await peopleOn(s, await orgToday(s));
  const own = desk ? null : await me(s, everyone);
  const names = await personNames(s);
  const rows = await s.tx
    .select({ award: engagementAwards, type: engagementAwardTypes.name })
    .from(engagementAwards)
    .innerJoin(engagementAwardTypes, eq(engagementAwardTypes.id, engagementAwards.typeId))
    .where(
      and(
        eq(engagementAwards.orgId, s.actor.orgId),
        own ? eq(engagementAwards.createdBy, s.actor.userId!) : undefined,
      ),
    )
    .orderBy(desc(engagementAwards.createdAt));
  const requests = await s.tx
    .select({ id: approvalRequests.id, entityId: approvalRequests.entityId })
    .from(approvalRequests)
    .where(
      and(eq(approvalRequests.orgId, s.actor.orgId), eq(approvalRequests.entityType, AWARD_ENTITY)),
    );
  const requestOf = new Map(requests.map((r) => [r.entityId, r.id]));
  const myPerson = [...everyone.values()].find((p) => p.userId === s.actor.userId)?.personId;
  return rows
    .filter(({ award }) => award.status === 'approved' || award.personId !== myPerson)
    .map(({ award, type }) => ({
      id: award.id,
      type,
      personId: award.personId,
      personName: names.get(award.personId) ?? '',
      nominatedBy: names.get(award.nominatorPersonId ?? '') ?? '',
      citation: award.citation,
      status: award.status,
      announcedOn: award.announcedOn,
      requestId: requestOf.get(award.id) ?? null,
    }));
}
