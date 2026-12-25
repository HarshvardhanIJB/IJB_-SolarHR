import { and, desc, eq, inArray } from '@solarhr/db/orm';
import { approvalRequests, companyChangeRequests, orgs, type Executor } from '@solarhr/db';
import { z } from 'zod';
import { corePermissions as p } from '../access/permissions';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError, ConflictError, ValidationError } from '../errors';
import { legalEntitiesResource } from '../resources';
import {
  assertNoOpenChange,
  COMPANY_APPROVAL_ENTITY,
  companyToday,
  parseOrInvalid,
  record,
} from './record';

/*
 * "Overtime is not used": one switch for a company that pays none (it gives comp off). While it is
 * on, no overtime is worked out or approved, its screen is switched off and no overtime policy can
 * be published. It is changed like the rest of the company set-up: one person proposes, a second
 * approves. The calculation stays: the law gives covered workers overtime at twice the rate, and
 * who is covered is a question for the company's advisers.
 */

/** Whether the company has switched overtime off. */
export async function overtimeNotUsed(ex: Executor, orgId: string): Promise<boolean> {
  const [org] = await ex
    .select({ notUsed: orgs.overtimeNotUsed })
    .from(orgs)
    .where(eq(orgs.id, orgId));
  return org?.notUsed === true;
}

/** Overtime that has to be finished before it can be switched off, for one attendance period. */
export interface OpenOvertime {
  /** `undecided`: waiting for an approval. `unpaid`: approved and not yet in a locked pay run. */
  kind: 'undecided' | 'unpaid';
  from: string;
  to: string;
  count: number;
}

type OpenCheck = (s: ScopedSession) => Promise<OpenOvertime[]>;
const openChecks: OpenCheck[] = [];

/** A module that holds overtime reports what is still open in it (once, at import). */
export function registerOpenOvertimeCheck(check: OpenCheck): void {
  if (!openChecks.includes(check)) openChecks.push(check);
}

async function openOvertime(s: ScopedSession): Promise<OpenOvertime[]> {
  const found: OpenOvertime[] = [];
  for (const check of openChecks) found.push(...(await check(s)));
  return found;
}

/** The switch is the whole company's: it needs the set-up right for every legal entity. */
const mayChange = (s: ScopedSession) =>
  s.allows(legalEntitiesResource, p['core.entity.manage'], { orgId: s.actor.orgId });

export interface OvertimeSetting {
  notUsed: boolean;
  canChange: boolean;
  /** A change waiting for the second person; only for those who may change the setting. */
  pending: { id: string; notUsed: boolean; approvalRequestId: string | null } | null;
  /** What stands in the way of switching overtime off; only for those who may, while it is on. */
  open: OpenOvertime[];
}

export async function getOvertimeSetting(s: ScopedSession): Promise<OvertimeSetting> {
  const orgId = s.actor.orgId;
  const notUsed = await overtimeNotUsed(s.tx, orgId);
  if (!(await mayChange(s))) return { notUsed, canChange: false, pending: null, open: [] };
  const [waiting] = await s.tx
    .select({ id: companyChangeRequests.id, payload: companyChangeRequests.payload })
    .from(companyChangeRequests)
    .where(
      and(
        eq(companyChangeRequests.orgId, orgId),
        eq(companyChangeRequests.subject, 'setting'),
        eq(companyChangeRequests.status, 'pending'),
      ),
    );
  const [approval] = waiting
    ? await s.tx
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.orgId, orgId),
            eq(approvalRequests.entityType, COMPANY_APPROVAL_ENTITY),
            inArray(approvalRequests.entityId, [waiting.id]),
          ),
        )
        .orderBy(desc(approvalRequests.createdAt))
        .limit(1)
    : [];
  return {
    notUsed,
    canChange: true,
    pending: waiting
      ? {
          id: waiting.id,
          notUsed: waiting.payload['overtimeNotUsed'] === true,
          approvalRequestId: approval?.id ?? null,
        }
      : null,
    open: notUsed ? [] : await openOvertime(s),
  };
}

export const overtimeProposalSchema = z.object({
  notUsed: z.boolean(),
  reason: z.string().trim().max(500).optional(),
});
export type OvertimeProposal = z.input<typeof overtimeProposalSchema>;

/**
 * Proposes switching overtime off (or on again). Refused while overtime is still open: the screen
 * lists what to finish first. Nothing changes until a second user approves.
 */
export async function proposeOvertimeSetting(s: ScopedSession, raw: OvertimeProposal) {
  if (!(await mayChange(s))) throw new AccessDeniedError();
  const input = parseOrInvalid(() => overtimeProposalSchema.parse(raw));
  const orgId = s.actor.orgId;
  const current = await overtimeNotUsed(s.tx, orgId);
  if (input.notUsed === current) throw new ValidationError('errors.company.nothingChanged');
  await assertNoOpenChange(s, 'setting', orgId);
  if (input.notUsed && (await openOvertime(s)).length > 0)
    throw new ConflictError('errors.company.overtimeOpen');
  return record(s, {
    subject: 'setting',
    kind: 'update',
    targetId: orgId,
    label: 'Overtime',
    payload: { overtimeNotUsed: input.notUsed },
    preview: [{ field: 'overtimeNotUsed', before: String(current), after: String(input.notUsed) }],
    effectiveOn: await companyToday(s.tx, orgId),
    reason: input.reason ?? null,
    legalEntityId: null,
  });
}

/** Writes an approved change of the switch; overtime opened while it waited still stands in the way. */
export async function applyOvertimeSetting(
  trusted: ScopedSession,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const notUsed = payload['overtimeNotUsed'] === true;
  if (notUsed && (await openOvertime(trusted)).length > 0)
    throw new ConflictError('errors.company.overtimeOpen');
  await trusted.tx
    .update(orgs)
    .set({ overtimeNotUsed: notUsed })
    .where(eq(orgs.id, trusted.actor.orgId));
  return { overtimeNotUsed: notUsed };
}
