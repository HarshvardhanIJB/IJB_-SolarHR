import { and, desc, eq } from '@solarhr/db/orm';
import { joinings, probationPeriods } from '@solarhr/db';
import { DomainError, getFieldCipher, hasPermission, ScopedSession } from '@solarhr/core';
import { listDocumentOwnerTypes, registerDocumentOwner } from '@solarhr/core/documents';
import '@solarhr/module-people';
import '@solarhr/module-onboarding';
import { registerOfferAcceptedHook } from '@solarhr/module-offers';
import { trustedSession } from './context';
import { openJoining } from './joinings';
import { registerPolicyOwner } from './policies';
import { registerProbationTimeline } from './probation';
import { PERSON_OWNER_TYPE, joiningPermissions as p } from './permissions';
import './conversion';
import './kit-sources';

/*
 * What the module plugs in, once at import: the owner of the documents made for a person (so scope
 * and the person's login come from the joining or probation record), the owner of the policy
 * library's files, the probation entries on the career timeline, and the hook that opens a joining
 * when an offer is accepted. The hook runs in the acceptance's transaction, so it must never fail it:
 * opening runs in a savepoint, a failure is logged by class only, and the joining is opened on the
 * first read instead.
 */

registerPolicyOwner();
registerProbationTimeline();

if (!listDocumentOwnerTypes().includes(PERSON_OWNER_TYPE))
  registerDocumentOwner(PERSON_OWNER_TYPE, async (s, personId) => {
    const allowed =
      hasPermission(s.actor, p['joining.record.manage']) ||
      hasPermission(s.actor, p['joining.probation.review']) ||
      hasPermission(s.actor, p['joining.probation.decide']);
    if (!allowed) return null;
    const t = trustedSession(s);
    const [joining] = await t.tx
      .select()
      .from(joinings)
      .where(and(eq(joinings.orgId, s.actor.orgId), eq(joinings.personId, personId)));
    if (joining)
      return {
        legalEntityId: joining.legalEntityId,
        departmentId: joining.departmentId,
        subjectUserId: joining.candidateUserId,
      };
    const [period] = await t.tx
      .select()
      .from(probationPeriods)
      .where(
        and(eq(probationPeriods.orgId, s.actor.orgId), eq(probationPeriods.personId, personId)),
      )
      .orderBy(desc(probationPeriods.createdAt))
      .limit(1);
    return period
      ? {
          legalEntityId: period.legalEntityId,
          departmentId: period.departmentId,
          subjectUserId: null,
        }
      : null;
  });

registerOfferAcceptedHook(async (s, event) => {
  try {
    await s.tx.transaction((inner) =>
      openJoining(new ScopedSession(inner, s.actor, getFieldCipher()), event.applicationId),
    );
  } catch (error) {
    if (!(error instanceof DomainError))
      console.warn(`[joining] could not open a joining after acceptance: ${(error as Error).name}`);
  }
});

export {};
