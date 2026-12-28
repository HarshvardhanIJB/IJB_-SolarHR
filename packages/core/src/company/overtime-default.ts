import { and, desc, eq } from '@solarhr/db/orm';
import { approvalRequests, companyChangeRequests, type Executor } from '@solarhr/db';
import { z } from 'zod';
import { corePermissions as p } from '../access/permissions';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ValidationError } from '../errors';
import { legalEntitiesResource } from '../resources';
import {
  assertNoOpenChange,
  COMPANY_APPROVAL_ENTITY,
  companyToday,
  parseOrInvalid,
  record,
} from './record';

/*
 * The overtime class new joiners get: `eligible` for statutory overtime, or `exempt` (comp off only).
 * The company must choose it; until it has, nobody is classed by default and pay behaves as it did.
 * It is changed like the rest of the company set-up (one proposes, a second approves), and the
 * approved changes are its history: a joiner takes the one in force on their joining day.
 */

export type OvertimeClass = 'eligible' | 'exempt';

const approvedSetting = (orgId: string) =>
  and(
    eq(companyChangeRequests.orgId, orgId),
    eq(companyChangeRequests.subject, 'setting'),
    eq(companyChangeRequests.status, 'approved'),
  );

/**
 * The company's choices, read once: what gives the default in force on any date (null for a date
 * before the first choice). Null itself while the company has never chosen.
 */
export async function overtimeDefaults(
  ex: Executor,
  orgId: string,
): Promise<((date: string) => OvertimeClass | null) | null> {
  const changes = await ex
    .select({
      payload: companyChangeRequests.payload,
      effectiveOn: companyChangeRequests.effectiveOn,
    })
    .from(companyChangeRequests)
    .where(approvedSetting(orgId))
    .orderBy(desc(companyChangeRequests.decidedAt), desc(companyChangeRequests.id));
  // Other settings are changed the same way; only those that choose the default count here.
  const chosen = changes.filter((c) => c.payload['overtimeDefaultClass'] !== undefined);
  if (chosen.length === 0) return null;
  return (date) => {
    const change = chosen.find((c) => c.effectiveOn !== null && c.effectiveOn <= date);
    const value = change?.payload['overtimeDefaultClass'];
    return value === 'eligible' || value === 'exempt' ? value : null;
  };
}

/** The default in force on a date, or null while the company has not chosen one. */
export async function overtimeDefaultOn(
  ex: Executor,
  orgId: string,
  date: string,
): Promise<OvertimeClass | null> {
  return (await overtimeDefaults(ex, orgId))?.(date) ?? null;
}

/** The setting is the whole company's: it needs the set-up right for every legal entity. */
const mayChange = (s: ScopedSession) =>
  s.allows(legalEntitiesResource, p['core.entity.manage'], { orgId: s.actor.orgId });

export interface OvertimeDefaultSetting {
  current: OvertimeClass | null;
  canChange: boolean;
  pending: { id: string; value: OvertimeClass; approvalRequestId: string | null } | null;
}

export async function getOvertimeDefault(s: ScopedSession): Promise<OvertimeDefaultSetting> {
  const orgId = s.actor.orgId;
  const current = await overtimeDefaultOn(s.tx, orgId, await companyToday(s.tx, orgId));
  if (!(await mayChange(s))) return { current, canChange: false, pending: null };
  const waiting = (
    await s.tx
      .select({ id: companyChangeRequests.id, payload: companyChangeRequests.payload })
      .from(companyChangeRequests)
      .where(
        and(
          eq(companyChangeRequests.orgId, orgId),
          eq(companyChangeRequests.subject, 'setting'),
          eq(companyChangeRequests.status, 'pending'),
        ),
      )
  ).find((c) => c.payload['overtimeDefaultClass'] !== undefined);
  if (!waiting) return { current, canChange: true, pending: null };
  const [approval] = await s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgId),
        eq(approvalRequests.entityType, COMPANY_APPROVAL_ENTITY),
        eq(approvalRequests.entityId, waiting.id),
      ),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  return {
    current,
    canChange: true,
    pending: {
      id: waiting.id,
      value: waiting.payload['overtimeDefaultClass'] as OvertimeClass,
      approvalRequestId: approval?.id ?? null,
    },
  };
}

export const overtimeDefaultSchema = z.object({
  value: z.enum(['eligible', 'exempt']),
  reason: z.string().trim().max(500).optional(),
});
export type OvertimeDefaultProposal = z.input<typeof overtimeDefaultSchema>;

/** Proposes the default for people joining from today; nothing changes until a second user approves. */
export async function proposeOvertimeDefault(s: ScopedSession, raw: OvertimeDefaultProposal) {
  if (!(await mayChange(s))) throw new AccessDeniedError();
  const input = parseOrInvalid(() => overtimeDefaultSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const before = await overtimeDefaultOn(s.tx, orgId, today);
  if (before === input.value) throw new ValidationError('errors.company.nothingChanged');
  await assertNoOpenChange(s, 'setting', orgId);
  return record(s, {
    subject: 'setting',
    kind: 'update',
    targetId: orgId,
    label: 'Overtime class of new joiners',
    payload: { overtimeDefaultClass: input.value },
    preview: [{ field: 'overtimeDefaultClass', before, after: input.value }],
    effectiveOn: today,
    reason: input.reason ?? null,
    legalEntityId: null,
  });
}
