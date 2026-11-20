import { and, desc, eq } from '@solarhr/db/orm';
import { contributionSettings } from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import type { StatutorySettings } from '@solarhr/payroll';
import { z } from 'zod';
import {
  approvalIdsFor,
  employmentFacts,
  orgToday,
  personFacts,
  requireDate,
  requirePermission,
  submitChange,
} from './common';
import { AUDIT, CONTRIBUTION_SETTING, compensationPermissions as p } from './permissions';

/*
 * Per-employee contribution settings (CMP-07), effective-dated and approved. They mirror the
 * `statutory` part of the payroll engine's `EmployeeInput`: PF basis and restriction, voluntary
 * PF, pension membership, ESI, professional-tax state and exemptions, labour welfare fund, and the
 * minimum-wage zone and skill. Rates and ceilings are never stored here: they are rule packs.
 * The age used for PF is derived from the date of birth when payroll input is built.
 */

export const contributionInput = z
  .strictObject({
    effectiveFrom: z.string(),
    pfMember: z.boolean(),
    pfRestrictToCeiling: z.boolean(),
    pfEpsMember: z.boolean(),
    pfVoluntary: z
      .discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('none') }),
        z.strictObject({ kind: z.literal('amount'), paise: z.string().regex(/^\d{1,12}$/) }),
        z.strictObject({
          kind: z.literal('percent'),
          percent: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/),
        }),
      ])
      .default({ kind: 'none' }),
    esiIsDisabled: z.boolean().default(false),
    esiWithinDisabilityWaiver: z.boolean().default(false),
    stateCode: z.string().regex(/^[A-Z]{2,3}$/),
    ptIsWoman: z.boolean().default(false),
    ptExempt: z.boolean().default(false),
    lwfApplicable: z.boolean().default(true),
    minWage: z
      .strictObject({ zone: z.string().min(1).max(64), skill: z.string().min(1).max(64) })
      .nullable()
      .default(null),
    note: z.string().trim().max(300).nullish(),
  })
  .refine((v) => v.pfMember || !v.pfEpsMember, { path: ['pfEpsMember'] });
export type ContributionInput = z.input<typeof contributionInput>;

export interface ContributionView {
  id: string;
  employmentId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: (typeof contributionSettings.$inferSelect)['status'];
  pfMember: boolean;
  pfRestrictToCeiling: boolean;
  pfEpsMember: boolean;
  pfVoluntary:
    { kind: 'none' } | { kind: 'amount'; paise: string } | { kind: 'percent'; percent: string };
  esiIsDisabled: boolean;
  esiWithinDisabilityWaiver: boolean;
  stateCode: string;
  ptIsWoman: boolean;
  ptExempt: boolean;
  lwfApplicable: boolean;
  minWage: { zone: string; skill: string } | null;
  note: string | null;
  requestedBy: string | null;
  approvalRequestId: string | null;
}

type Row = typeof contributionSettings.$inferSelect;

function view(r: Row, approvals: Map<string, string>): ContributionView {
  return {
    id: r.id,
    employmentId: r.employmentId,
    effectiveFrom: r.effectiveFrom,
    effectiveTo: r.effectiveTo,
    status: r.status,
    pfMember: r.pfMember,
    pfRestrictToCeiling: r.pfRestrictToCeiling,
    pfEpsMember: r.pfEpsMember,
    pfVoluntary:
      r.pfVoluntaryKind === 'amount'
        ? { kind: 'amount', paise: String(r.pfVoluntaryAmount ?? 0n) }
        : r.pfVoluntaryKind === 'percent'
          ? { kind: 'percent', percent: r.pfVoluntaryPercent ?? '0' }
          : { kind: 'none' },
    esiIsDisabled: r.esiIsDisabled,
    esiWithinDisabilityWaiver: r.esiWithinDisabilityWaiver,
    stateCode: r.stateCode,
    ptIsWoman: r.ptIsWoman,
    ptExempt: r.ptExempt,
    lwfApplicable: r.lwfApplicable,
    minWage:
      r.minWageZone && r.minWageSkill ? { zone: r.minWageZone, skill: r.minWageSkill } : null,
    note: r.note,
    requestedBy: r.createdBy,
    approvalRequestId: approvals.get(r.id) ?? null,
  };
}

export interface ContributionOverview {
  employmentId: string;
  canManage: boolean;
  current: ContributionView | null;
  pending: ContributionView | null;
  history: ContributionView[];
  /** The work state of the seat today, to prefill a first setting. */
  seatState: string | null;
}

export async function contributionOverview(
  s: ScopedSession,
  employmentId: string,
): Promise<ContributionOverview> {
  requirePermission(s, p['compensation.contribution.read']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const facts = await employmentFacts(s, employmentId, today, p['compensation.contribution.read']);
  const rows = await s.tx
    .select()
    .from(contributionSettings)
    .where(
      and(
        eq(contributionSettings.orgId, s.actor.orgId),
        eq(contributionSettings.employmentId, employmentId),
      ),
    )
    .orderBy(desc(contributionSettings.effectiveFrom), desc(contributionSettings.createdAt));
  const approvals = await approvalIdsFor(
    s,
    CONTRIBUTION_SETTING,
    rows.map((r) => r.id),
  );
  const views = rows.map((r) => view(r, approvals));
  const inForce = views.find(
    (v) =>
      (v.status === 'active' || v.status === 'superseded') &&
      v.effectiveFrom <= today &&
      (v.effectiveTo === null || v.effectiveTo >= today),
  );
  let canManage = true;
  try {
    await employmentFacts(s, employmentId, today, p['compensation.contribution.manage']);
  } catch {
    canManage = false;
  }
  return {
    employmentId,
    canManage,
    current: inForce ?? null,
    pending: views.find((v) => v.status === 'pending') ?? null,
    history: views.filter((v) => v.status !== 'pending' && v.id !== inForce?.id),
    seatState: facts.stateCode,
  };
}

export async function proposeContribution(
  s: ScopedSession,
  employmentId: string,
  raw: ContributionInput,
): Promise<{ id: string; approvalRequestId: string }> {
  requirePermission(s, p['compensation.contribution.manage']);
  const parsed = contributionInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.compensation.invalidContribution');
  const input = parsed.data;
  const effectiveFrom = requireDate(input.effectiveFrom);
  const facts = await employmentFacts(
    s,
    employmentId,
    effectiveFrom,
    p['compensation.contribution.manage'],
  );
  if (effectiveFrom < facts.startDate) throw new ValidationError('errors.compensation.beforeStart');
  const [pending] = await s.tx
    .select({ id: contributionSettings.id })
    .from(contributionSettings)
    .where(
      and(
        eq(contributionSettings.employmentId, employmentId),
        eq(contributionSettings.status, 'pending'),
      ),
    );
  if (pending) throw new ConflictError('errors.compensation.changePending');
  const [latest] = await s.tx
    .select({ from: contributionSettings.effectiveFrom })
    .from(contributionSettings)
    .where(
      and(
        eq(contributionSettings.employmentId, employmentId),
        eq(contributionSettings.status, 'active'),
      ),
    )
    .orderBy(desc(contributionSettings.effectiveFrom))
    .limit(1);
  if (latest && latest.from >= effectiveFrom)
    throw new ConflictError('errors.compensation.overlap');
  const vpf = input.pfVoluntary;
  if (vpf.kind !== 'none' && !input.pfMember)
    throw new ValidationError('errors.compensation.vpfNeedsPf');
  const [row] = await s.tx
    .insert(contributionSettings)
    .values({
      orgId: s.actor.orgId,
      employmentId,
      effectiveFrom,
      pfMember: input.pfMember,
      pfRestrictToCeiling: input.pfRestrictToCeiling,
      pfEpsMember: input.pfEpsMember,
      pfVoluntaryKind: vpf.kind,
      pfVoluntaryAmount: vpf.kind === 'amount' ? BigInt(vpf.paise) : null,
      pfVoluntaryPercent: vpf.kind === 'percent' ? vpf.percent : null,
      esiIsDisabled: input.esiIsDisabled,
      esiWithinDisabilityWaiver: input.esiWithinDisabilityWaiver,
      stateCode: input.stateCode,
      ptIsWoman: input.ptIsWoman,
      ptExempt: input.ptExempt,
      lwfApplicable: input.lwfApplicable,
      minWageZone: input.minWage?.zone ?? null,
      minWageSkill: input.minWage?.skill ?? null,
      status: 'pending',
      note: input.note ?? null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: contributionSettings.id });
  await s.audit({
    action: 'compensation.contribution.propose',
    entityType: AUDIT.contribution,
    entityId: employmentId,
    metadata: { recordId: row!.id, effectiveFrom },
  });
  const approval = await submitChange(s, {
    entityType: CONTRIBUTION_SETTING,
    entityId: row!.id,
    verb: 'Contribution settings',
    name: facts.personName,
    facts: personFacts(facts),
  });
  return { id: row!.id, approvalRequestId: approval.id };
}

/** Whole years of age on a date. */
export function ageOn(dateOfBirth: string, on: string): number {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [y, m, d] = on.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

/** The settings in force on a date as the payroll engine's `statutory` input. */
export function toStatutory(
  r: Row,
  ageYears: number,
): { statutory: StatutorySettings; stateCode: string } {
  const voluntary =
    r.pfVoluntaryKind === 'amount'
      ? { voluntary: { amount: r.pfVoluntaryAmount ?? 0n } }
      : r.pfVoluntaryKind === 'percent'
        ? { voluntary: { percent: r.pfVoluntaryPercent ?? '0' } }
        : {};
  return {
    stateCode: r.stateCode,
    statutory: {
      pf: r.pfMember
        ? {
            restrictToCeiling: r.pfRestrictToCeiling,
            epsMember: r.pfEpsMember,
            ageYears,
            ...voluntary,
          }
        : null,
      esi: {
        coveredEarlierInPeriod: false,
        isDisabled: r.esiIsDisabled,
        withinDisabilityWaiver: r.esiWithinDisabilityWaiver,
      },
      professionalTax: { isWoman: r.ptIsWoman, exempt: r.ptExempt },
      lwf: { applicable: r.lwfApplicable },
      minimumWage:
        r.minWageZone && r.minWageSkill ? { zone: r.minWageZone, skill: r.minWageSkill } : null,
    },
  };
}
