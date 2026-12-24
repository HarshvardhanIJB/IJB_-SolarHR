import { and, eq } from '@solarhr/db/orm';
import { engagementAwardTypes, engagementAwards } from '@solarhr/db';
import { ConflictError, defineApprovalEntity, type ScopedSession } from '@solarhr/core';
import { AWARD_ENTITY } from './awards';
import { orgToday, peopleOn } from './context';
import { LINKS, engagementEvents, tell } from './events';

type HandlerInput = Parameters<
  NonNullable<Parameters<typeof defineApprovalEntity>[0]['onApproved']>
>[0];

async function decide(
  s: ScopedSession,
  id: string,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn',
): Promise<void> {
  const [award] = await s.tx
    .select()
    .from(engagementAwards)
    .where(and(eq(engagementAwards.orgId, s.actor.orgId), eq(engagementAwards.id, id)))
    .for('update');
  if (!award || (award.status !== 'pending' && award.status !== 'sent_back')) {
    throw new ConflictError('errors.engagement.nominationDecided');
  }
  const today = await orgToday(s);
  await s.tx
    .update(engagementAwards)
    .set({
      status,
      announcedOn: status === 'approved' ? today : null,
      updatedBy: s.actor.userId,
    })
    .where(eq(engagementAwards.id, id));
  await s.audit({
    action: `engagement.award.${status}`,
    entityType: AWARD_ENTITY,
    entityId: id,
    before: { status: award.status },
    after: { status },
  });
  if (status !== 'approved') return;
  const [type] = await s.tx
    .select({ name: engagementAwardTypes.name })
    .from(engagementAwardTypes)
    .where(eq(engagementAwardTypes.id, award.typeId));
  const nominee = (await peopleOn(s, today)).get(award.personId);
  await tell(
    s,
    engagementEvents.awardAnnounced,
    [nominee?.userId ?? null],
    { award: type?.name ?? '' },
    LINKS.person(award.personId),
  );
}

export function registerAwardApproval(): void {
  defineApprovalEntity({
    entityType: AWARD_ENTITY,
    subject: 'person',
    readPermission: 'engagement.award.manage',
    onApproved: async ({ session, request }: HandlerInput) =>
      decide(session, request.entityId, 'approved'),
    onRejected: async ({ session, request }: HandlerInput) =>
      decide(session, request.entityId, 'rejected'),
    onSentBack: async ({ session, request }: HandlerInput) =>
      decide(session, request.entityId, 'sent_back'),
    onWithdrawn: async ({ session, request }: HandlerInput) =>
      decide(session, request.entityId, 'withdrawn'),
  });
}
