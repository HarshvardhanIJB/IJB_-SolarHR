import { and, asc, desc, eq, inArray } from '@solarhr/db/orm';
import {
  engagementPolicyPublications,
  joiningAcknowledgements,
  joiningPolicies,
  joiningPolicyVersions,
  type PublicationRow,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { policiesAsOf, requestAcknowledgement, versionInForce } from '@solarhr/module-joining';
import { z } from 'zod';
import { audienceInput, peopleIn } from './audience';
import {
  followable,
  orgDays,
  orgToday,
  peopleOn,
  personNames,
  placeNames,
  requireOrgWide,
  type Person,
} from './context';
import { addDays } from './pure/dates';

/*
 * Publishing a policy of the joining library (WP-18) to an audience. The asking, the signing and the
 * record of who signed which version are the joining module's; this says who is asked, asks again
 * when a new version takes effect, and reports who has not signed.
 */

export const AUDIT_PUBLICATION = 'engagement.policy_publication';

export const publishPolicyInput = z.strictObject({
  policyKey: z.string().min(1).max(100),
  audience: audienceInput,
  dueDays: z.number().int().min(1).max(365).default(14),
});

/** The policy in force under a key, with its version today. */
async function current(s: ScopedSession, policyKey: string, today: string) {
  const policies = await policiesAsOf(s.tx, s.actor.orgId, today);
  const policy = policies.find((p) => p.key === policyKey);
  if (!policy) return null;
  const version = await versionInForce(s.tx, s.actor.orgId, policy.id, today);
  return { policy, version };
}

/** The id of the version of a policy in force on a date, if it has one. */
export async function versionNow(
  s: ScopedSession,
  policyKey: string,
  today: string,
): Promise<string | null> {
  return (await current(s, policyKey, today))?.version?.id ?? null;
}

/** Every row of a policy over time: its versions and signatures hang on any of them. */
async function policyIds(s: ScopedSession, policyKey: string): Promise<string[]> {
  const rows = await s.tx
    .select({ id: joiningPolicies.id })
    .from(joiningPolicies)
    .where(and(eq(joiningPolicies.orgId, s.actor.orgId), eq(joiningPolicies.key, policyKey)));
  return rows.map((r) => r.id);
}

/**
 * Asks everyone of the audience who has no request for the version in force. Returns how many were
 * newly asked. Safe to run again: nobody is asked twice for one version.
 */
export async function askAudience(
  s: ScopedSession,
  publication: PublicationRow,
  everyone: Map<string, Person>,
  today: string,
): Promise<number> {
  const found = await current(s, publication.policyKey, today);
  if (!found?.version || !found.policy.requiresAcknowledgement) return 0;
  const asked = new Set(
    (
      await s.tx
        .select({ personId: joiningAcknowledgements.personId })
        .from(joiningAcknowledgements)
        .where(eq(joiningAcknowledgements.policyVersionId, found.version.id))
    ).map((r) => r.personId),
  );
  const missing = peopleIn(everyone, publication.audience)
    .map((p) => p.personId)
    .filter((id) => !asked.has(id));
  let total = 0;
  for (let at = 0; at < missing.length; at += 500) {
    const result = await requestAcknowledgement(s, {
      policyVersionId: found.version.id,
      personIds: missing.slice(at, at + 500),
      dueDate: addDays(today, publication.dueDays),
    });
    total += result.asked;
  }
  return total;
}

export async function publishPolicy(
  s: ScopedSession,
  raw: z.input<typeof publishPolicyInput>,
): Promise<{ asked: number }> {
  requireOrgWide(s.actor, 'engagement.policy.publish');
  const parsed = publishPolicyInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.engagement.publication');
  const input = parsed.data;
  const today = await orgToday(s);
  const found = await current(s, input.policyKey, today);
  if (!found) throw new NotFoundError();
  if (!found.version) throw new ConflictError('errors.engagement.policyNoVersion');
  if (!found.policy.requiresAcknowledgement) {
    throw new ConflictError('errors.engagement.policyNoSignature');
  }
  const everyone = await peopleOn(s, today);
  if (peopleIn(everyone, input.audience).length === 0) {
    throw new ValidationError('errors.engagement.audienceTooSmall');
  }
  const values = {
    audience: input.audience,
    dueDays: input.dueDays,
    status: 'active',
    updatedBy: s.actor.userId,
  };
  const [publication] = await s.tx
    .insert(engagementPolicyPublications)
    .values({
      ...values,
      orgId: s.actor.orgId,
      policyKey: input.policyKey,
      createdBy: s.actor.userId,
    })
    .onConflictDoUpdate({
      target: [engagementPolicyPublications.orgId, engagementPolicyPublications.policyKey],
      set: values,
    })
    .returning();
  await s.audit({
    action: 'engagement.policy.publish',
    entityType: AUDIT_PUBLICATION,
    entityId: publication!.id,
    after: { policyKey: input.policyKey, audience: input.audience, dueDays: input.dueDays },
  });
  return { asked: await askAudience(s, publication!, everyone, today) };
}

/** No more asking or reminding. What was asked and signed stays. */
export async function stopPublication(s: ScopedSession, policyKey: string): Promise<void> {
  requireOrgWide(s.actor, 'engagement.policy.publish');
  const [row] = await s.tx
    .update(engagementPolicyPublications)
    .set({ status: 'stopped', updatedBy: s.actor.userId })
    .where(
      and(
        eq(engagementPolicyPublications.orgId, s.actor.orgId),
        eq(engagementPolicyPublications.policyKey, policyKey),
      ),
    )
    .returning({ id: engagementPolicyPublications.id });
  if (!row) throw new NotFoundError();
  await s.audit({
    action: 'engagement.policy.stop',
    entityType: AUDIT_PUBLICATION,
    entityId: row.id,
  });
}

export interface PolicyItem {
  key: string;
  title: string;
  versionNo: number | null;
  publication: { status: string; dueDays: number; audience: PublicationRow['audience'] } | null;
  /** Counts for the version in force, over the people the viewer follows. */
  asked: number;
  signed: number;
}

/** The policies to publish (HR) or to follow (a manager, over their line). */
export async function listPolicies(s: ScopedSession): Promise<PolicyItem[]> {
  const line = await followable(s, 'engagement.policy.track');
  const today = await orgToday(s);
  const policies = await policiesAsOf(s.tx, s.actor.orgId, today);
  const publications = await s.tx
    .select()
    .from(engagementPolicyPublications)
    .where(eq(engagementPolicyPublications.orgId, s.actor.orgId));
  const out: PolicyItem[] = [];
  for (const policy of policies) {
    if (!policy.requiresAcknowledgement) continue;
    const publication = publications.find((p) => p.policyKey === policy.key);
    const version = await versionInForce(s.tx, s.actor.orgId, policy.id, today);
    const acks = version
      ? await s.tx
          .select({
            personId: joiningAcknowledgements.personId,
            status: joiningAcknowledgements.status,
          })
          .from(joiningAcknowledgements)
          .where(eq(joiningAcknowledgements.policyVersionId, version.id))
      : [];
    const seen = acks.filter((a) => !line || line.has(a.personId));
    if (line && seen.length === 0) continue;
    out.push({
      key: policy.key,
      title: policy.title,
      versionNo: version?.versionNo ?? null,
      publication: publication
        ? {
            status: publication.status,
            dueDays: publication.dueDays,
            audience: publication.audience,
          }
        : null,
      asked: seen.length,
      signed: seen.filter((a) => a.status === 'signed').length,
    });
  }
  return out;
}

export interface PolicyReportRow {
  id: string;
  personId: string;
  name: string;
  department: string;
  versionNo: number;
  /** True when this is the version in force today. */
  inForce: boolean;
  dueDate: string | null;
  signedOn: string | null;
  overdue: boolean;
}

/** Who has signed which version and who has not: everyone for HR, their own line for a manager. */
export async function policyReport(
  s: ScopedSession,
  policyKey: string,
): Promise<{ title: string; rows: PolicyReportRow[] }> {
  const line = await followable(s, 'engagement.policy.track');
  const today = await orgToday(s);
  const found = await current(s, policyKey, today);
  if (!found) throw new NotFoundError();
  const ids = await policyIds(s, policyKey);
  const acks = await s.tx
    .select({ ack: joiningAcknowledgements, versionNo: joiningPolicyVersions.versionNo })
    .from(joiningAcknowledgements)
    .innerJoin(
      joiningPolicyVersions,
      eq(joiningPolicyVersions.id, joiningAcknowledgements.policyVersionId),
    )
    .where(
      and(
        eq(joiningAcknowledgements.orgId, s.actor.orgId),
        inArray(joiningAcknowledgements.policyId, ids),
      ),
    )
    .orderBy(desc(joiningPolicyVersions.versionNo), asc(joiningAcknowledgements.dueDate));
  const visible = acks.filter((a) => !line || line.has(a.ack.personId));
  if (line && visible.length === 0) throw new NotFoundError();
  const names = await personNames(s);
  const everyone = await peopleOn(s, today);
  const departments = new Map(
    (await placeNames(s)).departments.map((d) => [d.id, d.name] as const),
  );
  const dayOf = await orgDays(s);
  const rows: PolicyReportRow[] = [];
  for (const { ack, versionNo } of visible) {
    const seat = everyone.get(ack.personId);
    const signed = ack.status === 'signed';
    rows.push({
      id: ack.id,
      personId: ack.personId,
      name: names.get(ack.personId) ?? '',
      department: seat ? (departments.get(seat.departmentId) ?? '') : '',
      versionNo,
      inForce: ack.policyVersionId === found.version?.id,
      dueDate: ack.dueDate,
      signedOn: ack.signedAt ? dayOf(ack.signedAt) : null,
      overdue: !signed && ack.dueDate !== null && ack.dueDate < today,
    });
  }
  rows.sort(
    (a, b) =>
      Number(Boolean(a.signedOn)) - Number(Boolean(b.signedOn)) ||
      a.name.localeCompare(b.name) ||
      b.versionNo - a.versionNo,
  );
  return { title: found.policy.title, rows };
}
