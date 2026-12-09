import { and, eq, inArray } from '@solarhr/db/orm';
import { people, personChangeRequests } from '@solarhr/db';
import {
  defineNotificationEvent,
  getFieldCipher,
  notify,
  ScopedSession,
  type ApprovalOutcomeContext,
} from '@solarhr/core';

/*
 * Closing a profile change request when its approval is decided, and telling the person. Used by
 * the profile-change approval and by the identifier and bank approvals, whose requests link to the
 * sealed row.
 */

export const changeDecided = defineNotificationEvent({
  key: 'people.change.decided',
  variables: ['sectionName', 'outcome'],
  defaultChannels: ['in_app'],
  english: {
    title: 'Your record change was {{outcome}}',
    body: 'Your request to change {{sectionName}} was {{outcome}}. Open “My changes” to see it.',
  },
});

export const SECTION_NAMES: Record<string, string> = {
  details: 'personal and contact details',
  address: 'your address',
  family: 'family members',
  emergency: 'emergency contacts',
  education: 'education',
  experience: 'previous experience',
  nomination: 'nominees',
  identifier: 'a statutory identifier',
  bank: 'your bank account',
};

const WORDS = {
  approved: 'approved',
  rejected: 'rejected',
  sent_back: 'sent back',
  withdrawn: 'withdrawn',
} as const;

export async function settleChangeRequest(
  { session, trusted, comment }: ApprovalOutcomeContext,
  where: { id: string } | { sealedRecordId: string },
  status: keyof typeof WORDS,
): Promise<void> {
  const [row] = await trusted.tx
    .update(personChangeRequests)
    .set({
      status,
      decidedBy: status === 'withdrawn' ? null : session.actor.userId,
      decidedAt: status === 'sent_back' ? null : new Date(),
      decisionComment: comment,
      updatedBy: session.actor.userId,
    })
    .where(
      and(
        eq(personChangeRequests.orgId, trusted.actor.orgId),
        'id' in where
          ? eq(personChangeRequests.id, where.id)
          : eq(personChangeRequests.sealedRecordId, where.sealedRecordId),
        inArray(personChangeRequests.status, ['pending', 'sent_back']),
      ),
    )
    .returning();
  if (!row) return;
  await session.audit({
    action: `people.change_request.${status}`,
    entityType: 'people.person',
    entityId: row.personId,
    metadata: { requestId: row.id, section: row.section },
  });
  if (status === 'withdrawn') return;
  const [person] = await trusted.tx
    .select({ userId: people.userId })
    .from(people)
    .where(eq(people.id, row.personId));
  if (!person?.userId) return;
  try {
    await session.tx.transaction((inner) =>
      notify(new ScopedSession(inner, session.actor, getFieldCipher()), {
        event: changeDecided,
        recipients: [person.userId!],
        vars: { sectionName: SECTION_NAMES[row.section] ?? row.section, outcome: WORDS[status] },
        link: { path: '/staff/me/changes' },
      }),
    );
  } catch (error) {
    console.warn(`[people] notice not sent: ${(error as Error).name}`);
  }
}
