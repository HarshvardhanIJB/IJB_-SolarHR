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
 * The company's own choices about overtime for eligible staff. The statute supplies the figures and
 * the comparison; the company decides what binds, so everything that would change pay or refuse
 * something is off until it chooses. Changed like the rest of the company set-up (one proposes, a
 * second approves); the approved changes are its history, so a period is worked out by what was in
 * force in it.
 */

export const overtimeRulesValueSchema = z.object({
  /**
   * Pay at least the statutory figure: the larger of the company's formula and twice the hourly wage
   * on the statutory minutes. Off: priced by the company's formula alone.
   */
  statutoryFloor: z.boolean(),
  /**
   * Count hours the statutory way (past the day's and the week's hours) in place of the company's
   * count. Off: the company's count.
   */
  statutoryHours: z.boolean(),
  /** Refuse an approval that would take the person past the quarter's hours. */
  ceilingBinds: z.boolean(),
  /** Refuse an approval that would take a day past the daily hours. */
  dailyHoursBind: z.boolean(),
  /** Refuse an approval that would take a week past the weekly hours. */
  weeklyHoursBind: z.boolean(),
  /** A month cannot close while a rest day owed is past its window. */
  restDayBinds: z.boolean(),
  /**
   * A weekly off worked, paid as holiday work and also counting as overtime: the `larger` of the two
   * for those hours, or `both`. It arises only with the floor or statutory hours on.
   */
  weeklyOffMoney: z.enum(['larger', 'both']),
  /** Whether work on a public holiday that is not a weekly off also earns a rest day. */
  holidayRestDay: z.boolean(),
  /** The multiple of wages the floor pays, in hundredths; never under twice. */
  rateMultipleHundredths: z.number().int().min(200).max(500),
  /** Whether a month can close only once its overtime register is verified. */
  registerRequired: z.boolean(),
});
export type OvertimeRules = z.infer<typeof overtimeRulesValueSchema>;

export const DEFAULT_OVERTIME_RULES: OvertimeRules = {
  statutoryFloor: false,
  statutoryHours: false,
  ceilingBinds: false,
  dailyHoursBind: false,
  weeklyHoursBind: false,
  restDayBinds: false,
  weeklyOffMoney: 'larger',
  holidayRestDay: false,
  rateMultipleHundredths: 200,
  registerRequired: false,
};

export const overtimeRulesSchema = overtimeRulesValueSchema.extend({
  reason: z.string().trim().max(500).optional(),
});
export type OvertimeRulesProposal = z.input<typeof overtimeRulesSchema>;

const settingsOf = (orgId: string) =>
  and(eq(companyChangeRequests.orgId, orgId), eq(companyChangeRequests.subject, 'setting'));

/** The choices in force on a date: the latest approved ones, else the defaults. */
export async function overtimeRulesOn(
  ex: Executor,
  orgId: string,
  date: string,
): Promise<OvertimeRules> {
  const changes = await ex
    .select({
      payload: companyChangeRequests.payload,
      effectiveOn: companyChangeRequests.effectiveOn,
    })
    .from(companyChangeRequests)
    .where(and(settingsOf(orgId), eq(companyChangeRequests.status, 'approved')))
    .orderBy(desc(companyChangeRequests.decidedAt), desc(companyChangeRequests.id));
  const change = changes.find(
    (c) => c.payload['overtimeRules'] && c.effectiveOn !== null && c.effectiveOn <= date,
  );
  const parsed = overtimeRulesValueSchema.safeParse(change?.payload['overtimeRules']);
  return parsed.success ? parsed.data : DEFAULT_OVERTIME_RULES;
}

const mayChange = (s: ScopedSession) =>
  s.allows(legalEntitiesResource, p['core.entity.manage'], { orgId: s.actor.orgId });

export interface OvertimeRulesSetting {
  current: OvertimeRules;
  canChange: boolean;
  pending: { id: string; value: OvertimeRules; approvalRequestId: string | null } | null;
}

export async function getOvertimeRules(s: ScopedSession): Promise<OvertimeRulesSetting> {
  const orgId = s.actor.orgId;
  const current = await overtimeRulesOn(s.tx, orgId, await companyToday(s.tx, orgId));
  if (!(await mayChange(s))) return { current, canChange: false, pending: null };
  const waiting = (
    await s.tx
      .select({ id: companyChangeRequests.id, payload: companyChangeRequests.payload })
      .from(companyChangeRequests)
      .where(and(settingsOf(orgId), eq(companyChangeRequests.status, 'pending')))
  ).find((c) => c.payload['overtimeRules']);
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
      value: overtimeRulesValueSchema.parse(waiting.payload['overtimeRules']),
      approvalRequestId: approval?.id ?? null,
    },
  };
}

/** Proposes the choices from today; nothing changes until a second user approves. */
export async function proposeOvertimeRules(s: ScopedSession, raw: OvertimeRulesProposal) {
  if (!(await mayChange(s))) throw new AccessDeniedError();
  const { reason, ...value } = parseOrInvalid(() => overtimeRulesSchema.parse(raw));
  const orgId = s.actor.orgId;
  const today = await companyToday(s.tx, orgId);
  const before = await overtimeRulesOn(s.tx, orgId, today);
  const changed = (Object.keys(value) as (keyof OvertimeRules)[]).filter(
    (key) => value[key] !== before[key],
  );
  if (changed.length === 0) throw new ValidationError('errors.company.nothingChanged');
  await assertNoOpenChange(s, 'setting', orgId);
  return record(s, {
    subject: 'setting',
    kind: 'update',
    targetId: orgId,
    label: 'Overtime rules',
    payload: { overtimeRules: value },
    preview: changed.map((key) => ({
      field: `overtimeRules.${key}`,
      before: String(before[key]),
      after: String(value[key]),
    })),
    effectiveOn: today,
    reason: reason ?? null,
    legalEntityId: null,
  });
}
