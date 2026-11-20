import { and, eq, inArray, sql } from '@solarhr/db/orm';
import {
  employments,
  payAssignments,
  salaryStructures,
  salaryStructureVersions,
} from '@solarhr/db';
import { hasPermission, type ScopedSession } from '@solarhr/core';
import { personCondition, registerTimelineSource } from '@solarhr/module-people';
import { compensationPermissions as p } from './permissions';

/*
 * Pay revisions on the career timeline. The entries never carry an amount: only the date, the
 * reason and the structure. A viewer without `compensation.pay.read` for the person sees the
 * people module's labelled "restricted" row instead.
 */

export const TIMELINE_KEY = 'compensation';

const REASON_TEXT: Record<string, string> = {
  joining: 'Pay set at joining',
  revision: 'Pay revision',
  promotion: 'Pay revised on promotion',
  correction: 'Pay corrected',
  other: 'Pay change',
};

async function canSeePay(s: ScopedSession, personId: string): Promise<boolean> {
  if (!hasPermission(s.actor, p['compensation.pay.read'])) return false;
  try {
    const cond = await personCondition(s, p['compensation.pay.read']);
    const result = await s.tx.execute<{ ok: boolean }>(
      sql`select exists (select 1 from people where people.id = ${personId}::uuid and ${cond}) as ok`,
    );
    return result.rows[0]?.ok === true;
  } catch {
    return false;
  }
}

export function registerCompensationTimeline(): void {
  registerTimelineSource({
    key: TIMELINE_KEY,
    label: 'Compensation',
    canRead: canSeePay,
    async load(s, personId) {
      const rows = await s.tx
        .select({
          from: payAssignments.effectiveFrom,
          reason: payAssignments.reason,
          structure: salaryStructures.name,
          code: salaryStructures.code,
        })
        .from(payAssignments)
        .innerJoin(employments, eq(employments.id, payAssignments.employmentId))
        .innerJoin(
          salaryStructureVersions,
          eq(salaryStructureVersions.id, payAssignments.structureVersionId),
        )
        .innerJoin(salaryStructures, eq(salaryStructures.id, salaryStructureVersions.structureId))
        .where(
          and(
            eq(payAssignments.orgId, s.actor.orgId),
            eq(employments.personId, personId),
            inArray(payAssignments.status, ['active', 'superseded']),
          ),
        );
      return rows.map((r) => ({
        date: r.from,
        kind: 'pay',
        from: null,
        // Words only, never an amount.
        to: REASON_TEXT[r.reason] ?? REASON_TEXT.other!,
        detail: `${r.structure} (${r.code})`,
      }));
    },
  });
}
