import { and, eq, ne } from '@solarhr/db/orm';
import { automationRules, automationRuleVersions } from '@solarhr/db';
import {
  AccessDeniedError,
  defineApprovalEntity,
  grantsFor,
  registerApproverResolver,
  type ScopedSession,
} from '@solarhr/core';
import {
  APPROVAL_ENTITY,
  APPROVER_RESOLVER,
  AUDIT,
  automationPermissions as p,
} from './permissions';
import { ruleApprovers } from './reach';

/*
 * A rule version that sets a field or calls a webhook waits for a second person: anybody holding
 * `automation.rule.approve` for the whole company except whoever wrote it. With nobody else, the
 * request waits and the rule screen says so. Meanwhile the version already approved keeps running.
 */

/** Makes a version the one that runs, as its author. */
export async function activateVersion(
  s: ScopedSession,
  version: typeof automationRuleVersions.$inferSelect,
  at: Date,
): Promise<void> {
  await s.tx
    .update(automationRuleVersions)
    .set({ status: 'superseded' })
    .where(
      and(
        eq(automationRuleVersions.ruleId, version.ruleId),
        eq(automationRuleVersions.status, 'approved'),
        ne(automationRuleVersions.id, version.id),
      ),
    );
  const [rule] = await s.tx
    .select()
    .from(automationRules)
    .where(eq(automationRules.id, version.ruleId))
    .for('update');
  await s.tx
    .update(automationRules)
    .set({
      activeVersionId: version.id,
      ownerUserId: version.createdBy,
      // A changed rule starts from now: it does not reach back for what the old one let pass.
      ...(rule?.enabled ? { enabledAt: at } : {}),
      lastErrorCode: null,
      lastErrorAt: null,
      troubleCode: null,
      troubleAt: null,
      troubleCount: 0,
      cappedAt: null,
      heldCount: 0,
    })
    .where(eq(automationRules.id, version.ruleId));
}

async function decide(
  trusted: ScopedSession,
  versionId: string,
  status: 'approved' | 'rejected' | 'sent_back' | 'withdrawn' | 'pending',
): Promise<void> {
  const [version] = await trusted.tx
    .update(automationRuleVersions)
    .set({ status, decidedAt: status === 'pending' ? null : new Date() })
    .where(eq(automationRuleVersions.id, versionId))
    .returning();
  if (!version) return;
  if (status === 'approved') await activateVersion(trusted, version, new Date());
  await trusted.audit({
    action: `automation.rule_version.${status}`,
    entityType: AUDIT.version,
    entityId: version.id,
    metadata: { ruleId: version.ruleId, version: version.version },
  });
}

export function registerAutomationApprovals(): void {
  registerApproverResolver(APPROVER_RESOLVER, ({ session, onDate }) =>
    ruleApprovers(session.tx, session.actor.orgId, onDate),
  );
  defineApprovalEntity({
    entityType: APPROVAL_ENTITY,
    subject: 'none',
    noSubjectReason: 'A rule is about no one person: it says what to do for whoever matches it',
    readPermission: p['automation.rule.read'],
    // A sent-back version whose author has left can be closed by an approver (rules.ts).
    systemWithdrawable: true,
    // Whatever route brought the request here (fallback, reassignment, delegation).
    beforeApprove: async ({ session }) => {
      const holds = grantsFor(session.actor, p['automation.rule.approve']).some(
        (g) => g.scopeType === 'all',
      );
      if (!holds) throw new AccessDeniedError('errors.automation.notApprover');
    },
    onApproved: ({ trusted, request }) => decide(trusted, request.entityId, 'approved'),
    onRejected: ({ trusted, request }) => decide(trusted, request.entityId, 'rejected'),
    onSentBack: ({ trusted, request }) => decide(trusted, request.entityId, 'sent_back'),
    onWithdrawn: ({ trusted, request }) => decide(trusted, request.entityId, 'withdrawn'),
    onResubmitted: ({ trusted, request }) => decide(trusted, request.entityId, 'pending'),
  });
}
