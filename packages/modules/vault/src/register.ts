import { defineApprovalEntity } from '@solarhr/core';
import { eq, sql } from '@solarhr/db/orm';
import { approvalRequests, legalHolds, people } from '@solarhr/db';
import { registerRemovableFileOwner } from '@solarhr/core/documents';
import { EXPORT_ENTITY, EXPORT_OWNER_TYPE, POLICY_ENTITY, RELEASE_ENTITY } from './constants';
import { decideExport } from './exports';
import { approveHoldRelease, dropHoldRelease } from './holds';
import './permissions';
import { decidePolicyChange } from './policy';

let done = false;

/** Declares the module's three approvals and its temporary files (idempotent). */
export function registerVaultModule(): void {
  if (done) return;
  done = true;
  registerRemovableFileOwner('vault', EXPORT_OWNER_TYPE);
  defineApprovalEntity({
    entityType: POLICY_ENTITY,
    subject: 'none',
    noSubjectReason: 'Which signature methods count is about no one person.',
    readPermission: 'vault.policy.manage',
    onApproved: ({ session, trusted, request }) =>
      decidePolicyChange(trusted, request.entityId, 'approved', session.actor.userId),
    onRejected: ({ session, trusted, request }) =>
      decidePolicyChange(trusted, request.entityId, 'rejected', session.actor.userId),
    onWithdrawn: ({ trusted, request }) =>
      decidePolicyChange(trusted, request.entityId, 'withdrawn', null),
  });
  // The person a hold or an export is about neither sees the request nor decides it, ever.
  defineApprovalEntity({
    entityType: RELEASE_ENTITY,
    subject: 'optional',
    hiddenFromSubject: 'always',
    // A hold on one document can be about more than one person: all of them are its subjects.
    currentSubjects: async (s, request) => {
      const [hold] = await s.tx
        .select({ personIds: legalHolds.personIds, partyUserIds: legalHolds.partyUserIds })
        .from(legalHolds)
        .where(eq(legalHolds.id, request.entityId));
      // The parties to a held case are refused as approvers like the people themselves.
      return hold ? [...hold.personIds, ...hold.partyUserIds] : [];
    },
    hiddenFromSql: (user) => sql`exists (
      select 1 from ${legalHolds}
       where ${legalHolds.id} = ${approvalRequests.entityId}
         and (${user} = any(${legalHolds.partyUserIds}) or exists (
           select 1 from ${people}
            where ${people.id} = any(${legalHolds.personIds}) and ${people.userId} = ${user})))`,
    readPermission: 'vault.hold.release',
    onApproved: ({ session, trusted, request }) =>
      approveHoldRelease(session, trusted, request.entityId),
    onRejected: ({ trusted, request }) => dropHoldRelease(trusted, request.entityId),
    onWithdrawn: ({ trusted, request }) => dropHoldRelease(trusted, request.entityId),
  });
  defineApprovalEntity({
    entityType: EXPORT_ENTITY,
    subject: 'optional',
    hiddenFromSubject: 'always',
    readPermission: 'vault.export.approve',
    onApproved: ({ session, trusted, request }) =>
      decideExport(session, trusted, request.entityId, 'approved'),
    onRejected: ({ session, trusted, request }) =>
      decideExport(session, trusted, request.entityId, 'rejected'),
    onWithdrawn: ({ session, trusted, request }) =>
      decideExport(session, trusted, request.entityId, 'withdrawn'),
  });
}
