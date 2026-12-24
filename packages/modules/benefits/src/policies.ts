import { and, asc, desc, eq, gte, inArray, isNull, or } from '@solarhr/db/orm';
import {
  benefitDeductions,
  benefitEnrolments,
  benefitPolicies,
  benefitPolicyRates,
  benefitPolicyVersions,
  benefitSettings,
  grades,
  legalEntities,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { parsePaise } from '@solarhr/module-expenses/pure';
import { z } from 'zod';
import {
  AUDIT,
  BENEFIT_KINDS,
  DEDUCTION_STARTS,
  DEFAULT_WINDOW_DAYS,
  EMPLOYMENT_TYPES,
  EXIT_COVER_RULES,
  MEMBER_CLASSES,
  PART_MONTHS,
  UNPAID_LEAVE_RULES,
  type ExitCoverRule,
} from './constants';
import { employmentChains, orgToday, parse, requirePermission } from './context';
import { benefitPermissions as p } from './permissions';
import { exitCoverEnd, type CoverRule, type DateRange, type Rate } from './pure';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.string().regex(/^\d{1,15}$/, 'errors.benefits.badAmount');

export const policyInput = z
  .object({
    kind: z.enum(BENEFIT_KINDS),
    name: z.string().trim().min(3).max(120),
    insurer: z.string().trim().min(2).max(120),
    policyNumber: z.string().trim().min(2).max(60),
    periodFrom: isoDate,
    periodTo: isoDate,
    legalEntityIds: z.array(z.uuid()).min(1).nullable(),
    employmentTypes: z.array(z.enum(EMPLOYMENT_TYPES)).min(1).nullable(),
    excludesEsi: z.boolean(),
  })
  .refine((v) => v.periodTo >= v.periodFrom, {
    path: ['periodTo'],
    message: 'errors.benefits.badPeriod',
  });
export type PolicyInput = z.input<typeof policyInput>;

const coverInput = z.object({
  memberClass: z.enum(MEMBER_CLASSES),
  minAge: z.number().int().min(0).max(120).nullable(),
  maxAge: z.number().int().min(0).max(120).nullable(),
  maxCount: z.number().int().min(1).max(20).nullable(),
});
const rateInput = z.object({
  gradeId: z.uuid().nullable(),
  memberClass: z.enum(MEMBER_CLASSES),
  /** Paise as digits. */
  sumInsured: amount,
  premium: amount,
  employee: amount,
});
export const termsInput = z.object({
  effectiveFrom: isoDate,
  covers: z.array(coverInput).min(1).max(MEMBER_CLASSES.length),
  deductionStart: z.enum(DEDUCTION_STARTS),
  partMonth: z.enum(PART_MONTHS),
  unpaidLeave: z.enum(UNPAID_LEAVE_RULES),
  exitCover: z.enum(EXIT_COVER_RULES),
  rates: z.array(rateInput).min(1).max(400),
});
export type TermsInput = z.input<typeof termsInput>;

export type PolicyRow = typeof benefitPolicies.$inferSelect;
export type VersionRow = typeof benefitPolicyVersions.$inferSelect;

export interface PolicyTerms {
  version: VersionRow;
  covers: CoverRule[];
  rates: Rate[];
}

export const periodOf = (policy: Pick<PolicyRow, 'periodFrom' | 'periodTo'>): DateRange => ({
  from: policy.periodFrom,
  to: policy.periodTo,
});

// --------------------------------------------------------------------------------------- settings

export interface WindowDays {
  joinWindowDays: number;
  renewalWindowDays: number;
  eventWindowDays: number;
}

export async function readWindowDays(s: ScopedSession): Promise<WindowDays> {
  const [row] = await s.tx
    .select()
    .from(benefitSettings)
    .where(eq(benefitSettings.orgId, s.actor.orgId));
  return {
    joinWindowDays: row?.joinWindowDays ?? DEFAULT_WINDOW_DAYS.join,
    renewalWindowDays: row?.renewalWindowDays ?? DEFAULT_WINDOW_DAYS.renewal,
    eventWindowDays: row?.eventWindowDays ?? DEFAULT_WINDOW_DAYS.event,
  };
}

const days = z.number().int().min(1).max(366);
export const windowDaysInput = z.object({
  joinWindowDays: days,
  renewalWindowDays: days,
  eventWindowDays: days,
});

export async function saveWindowDays(s: ScopedSession, raw: WindowDays): Promise<void> {
  requirePermission(s, p['benefits.policy.manage']);
  const input = parse(windowDaysInput, raw);
  const before = await readWindowDays(s);
  await s.tx
    .insert(benefitSettings)
    .values({ ...input, orgId: s.actor.orgId, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: benefitSettings.orgId,
      set: { ...input, updatedBy: s.actor.userId, updatedAt: new Date() },
    });
  await s.audit({
    action: 'benefits.settings.update',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    before: { ...before },
    after: { ...input },
  });
}

// ------------------------------------------------------------------------------------------- terms

export async function ratesOf(s: ScopedSession, versionId: string): Promise<Rate[]> {
  return s.tx
    .select({
      gradeId: benefitPolicyRates.gradeId,
      memberClass: benefitPolicyRates.memberClass,
      sumInsuredPaise: benefitPolicyRates.sumInsuredPaise,
      premiumPaise: benefitPolicyRates.premiumPaise,
      employeePaise: benefitPolicyRates.employeePaise,
    })
    .from(benefitPolicyRates)
    .where(
      and(eq(benefitPolicyRates.orgId, s.actor.orgId), eq(benefitPolicyRates.versionId, versionId)),
    );
}

async function versionsOf(s: ScopedSession, policyId: string): Promise<VersionRow[]> {
  return s.tx
    .select()
    .from(benefitPolicyVersions)
    .where(
      and(
        eq(benefitPolicyVersions.orgId, s.actor.orgId),
        eq(benefitPolicyVersions.policyId, policyId),
      ),
    )
    .orderBy(asc(benefitPolicyVersions.effectiveFrom));
}

/** The terms in force on a date (the first ones for a date before them), or null without any. */
export async function termsOn(
  s: ScopedSession,
  policyId: string,
  date: string,
): Promise<PolicyTerms | null> {
  const versions = await versionsOf(s, policyId);
  const version = [...versions].reverse().find((v) => v.effectiveFrom <= date) ?? versions[0];
  if (!version) return null;
  return { version, covers: version.covers, rates: await ratesOf(s, version.id) };
}

/** `termsOn` for many policies, in two queries however many there are. */
export async function termsForAll(
  s: ScopedSession,
  policyIds: readonly string[],
  date: string,
): Promise<Map<string, PolicyTerms>> {
  const out = new Map<string, PolicyTerms>();
  if (policyIds.length === 0) return out;
  const versions = await s.tx
    .select()
    .from(benefitPolicyVersions)
    .where(
      and(
        eq(benefitPolicyVersions.orgId, s.actor.orgId),
        inArray(benefitPolicyVersions.policyId, [...policyIds]),
      ),
    )
    .orderBy(asc(benefitPolicyVersions.effectiveFrom));
  const chosen = new Map<string, VersionRow>();
  for (const version of versions) {
    const held = chosen.get(version.policyId);
    if (!held || version.effectiveFrom <= date) chosen.set(version.policyId, version);
  }
  if (chosen.size === 0) return out;
  const rates = await s.tx
    .select()
    .from(benefitPolicyRates)
    .where(
      and(
        eq(benefitPolicyRates.orgId, s.actor.orgId),
        inArray(
          benefitPolicyRates.versionId,
          [...chosen.values()].map((v) => v.id),
        ),
      ),
    );
  for (const [policyId, version] of chosen)
    out.set(policyId, {
      version,
      covers: version.covers,
      rates: rates.filter((r) => r.versionId === version.id),
    });
  return out;
}

export async function lockPolicy(s: ScopedSession, policyId: string): Promise<PolicyRow> {
  const [row] = await s.tx
    .select()
    .from(benefitPolicies)
    .where(and(eq(benefitPolicies.orgId, s.actor.orgId), eq(benefitPolicies.id, policyId)))
    .for('update');
  if (!row) throw new NotFoundError();
  return row;
}

export async function policyRow(s: ScopedSession, policyId: string): Promise<PolicyRow> {
  const [row] = await s.tx
    .select()
    .from(benefitPolicies)
    .where(and(eq(benefitPolicies.orgId, s.actor.orgId), eq(benefitPolicies.id, policyId)));
  if (!row) throw new NotFoundError();
  return row;
}

async function writeTerms(
  s: ScopedSession,
  versionId: string,
  rates: z.output<typeof rateInput>[],
) {
  const seen = new Set<string>();
  const rows = rates.map((r) => {
    const key = `${r.gradeId ?? ''}:${r.memberClass}`;
    if (seen.has(key)) throw new ValidationError('errors.benefits.duplicateRate');
    seen.add(key);
    const premiumPaise = parsePaise(r.premium);
    const employeePaise = parsePaise(r.employee);
    if (employeePaise > premiumPaise) throw new ValidationError('errors.benefits.shareOverPremium');
    return {
      orgId: s.actor.orgId,
      versionId,
      gradeId: r.gradeId,
      memberClass: r.memberClass,
      sumInsuredPaise: parsePaise(r.sumInsured),
      premiumPaise,
      employeePaise,
      createdBy: s.actor.userId,
    };
  });
  await s.tx.insert(benefitPolicyRates).values(rows);
}

/**
 * The terms of a policy. While it is a draft they replace what it has; once it is active they are
 * never changed: new terms start on a later date (today or after), for enrolments made from then.
 */
export async function saveTerms(
  s: ScopedSession,
  policyId: string,
  raw: TermsInput,
): Promise<{ versionId: string }> {
  requirePermission(s, p['benefits.policy.manage']);
  const today = await orgToday(s.tx, s.actor.orgId);
  const input = parse(termsInput, raw);
  const policy = await lockPolicy(s, policyId);
  if (policy.status === 'closed') throw new ConflictError('errors.benefits.policyClosed');
  if (new Set(input.covers.map((c) => c.memberClass)).size !== input.covers.length)
    throw new ValidationError('errors.benefits.duplicateCover');
  if (!input.covers.some((c) => c.memberClass === 'self'))
    throw new ValidationError('errors.benefits.selfRequired');
  if (!input.rates.some((r) => r.memberClass === 'self'))
    throw new ValidationError('errors.benefits.selfRequired');
  const versions = await versionsOf(s, policyId);
  if (policy.status === 'draft') {
    for (const old of versions) {
      await s.tx.delete(benefitPolicyRates).where(eq(benefitPolicyRates.versionId, old.id));
      await s.tx.delete(benefitPolicyVersions).where(eq(benefitPolicyVersions.id, old.id));
    }
  } else {
    const latest = versions.at(-1);
    if (
      (latest && input.effectiveFrom <= latest.effectiveFrom) ||
      input.effectiveFrom < today ||
      input.effectiveFrom > policy.periodTo
    )
      throw new ValidationError('errors.benefits.termsDate');
    // New terms may change the amount, never how a part month counts once anyone is paying.
    const [set] = await s.tx
      .select({ partMonth: benefitDeductions.partMonth })
      .from(benefitDeductions)
      .where(
        and(eq(benefitDeductions.orgId, s.actor.orgId), eq(benefitDeductions.policyId, policyId)),
      )
      .limit(1);
    if (set && input.partMonth !== set.partMonth)
      throw new ValidationError('errors.benefits.partMonthFixed');
  }
  const { rates, ...terms } = input;
  const [version] = await s.tx
    .insert(benefitPolicyVersions)
    .values({ ...terms, orgId: s.actor.orgId, policyId, createdBy: s.actor.userId })
    .returning({ id: benefitPolicyVersions.id });
  await writeTerms(s, version!.id, rates);
  await s.audit({
    action: 'benefits.policy.terms',
    entityType: AUDIT.policy,
    entityId: policyId,
    after: { effectiveFrom: input.effectiveFrom, rates: rates.length },
  });
  return { versionId: version!.id };
}

export async function createPolicy(s: ScopedSession, raw: PolicyInput): Promise<{ id: string }> {
  requirePermission(s, p['benefits.policy.manage']);
  const input = parse(policyInput, raw);
  const [row] = await s.tx
    .insert(benefitPolicies)
    .values({ ...input, orgId: s.actor.orgId, createdBy: s.actor.userId })
    .onConflictDoNothing()
    .returning({ id: benefitPolicies.id });
  if (!row) throw new ConflictError('errors.benefits.duplicatePolicy');
  await s.audit({
    action: 'benefits.policy.create',
    entityType: AUDIT.policy,
    entityId: row.id,
    after: { name: input.name, kind: input.kind },
  });
  return row;
}

/** Changes a draft policy; an active one keeps what it was activated with. */
export async function updatePolicy(
  s: ScopedSession,
  policyId: string,
  raw: PolicyInput,
): Promise<void> {
  requirePermission(s, p['benefits.policy.manage']);
  const input = parse(policyInput, raw);
  const policy = await lockPolicy(s, policyId);
  if (policy.status !== 'draft') throw new ConflictError('errors.benefits.notDraft');
  await s.tx
    .update(benefitPolicies)
    .set({ ...input, updatedBy: s.actor.userId })
    .where(eq(benefitPolicies.id, policyId));
  await s.audit({
    action: 'benefits.policy.update',
    entityType: AUDIT.policy,
    entityId: policyId,
    after: { name: input.name, kind: input.kind },
  });
}

/**
 * A policy is closed only when nothing hangs on it: no cover still being paid for (HR ends it person
 * by person from the Members screen, each with a second approver) and no request waiting.
 */
async function refuseWhileInUse(s: ScopedSession, policyId: string): Promise<void> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const running = await s.tx
    .select({
      personId: benefitDeductions.personId,
      employmentId: benefitDeductions.employmentId,
      exitCover: benefitDeductions.exitCover,
    })
    .from(benefitDeductions)
    .where(
      and(
        eq(benefitDeductions.orgId, s.actor.orgId),
        eq(benefitDeductions.policyId, policyId),
        gte(benefitDeductions.periodTo, today),
        or(isNull(benefitDeductions.toDate), gte(benefitDeductions.toDate, today)),
      ),
    );
  // A leaver's cover ended with the exit, though their row stays: what they still owe is collected or
  // written off whatever the policy's status.
  const chains = await employmentChains(
    s,
    running.map((x) => x.personId),
  );
  const paying = running.some((x) => {
    const left = chains.get(x.employmentId)?.endsOn;
    return !left || exitCoverEnd(left, x.exitCover as ExitCoverRule) >= today;
  });
  if (paying) throw new ConflictError('errors.benefits.policyHasCover');
  const [waiting] = await s.tx
    .select({ id: benefitEnrolments.id })
    .from(benefitEnrolments)
    .where(
      and(
        eq(benefitEnrolments.orgId, s.actor.orgId),
        eq(benefitEnrolments.policyId, policyId),
        inArray(benefitEnrolments.status, ['pending', 'sent_back']),
      ),
    )
    .limit(1);
  if (waiting) throw new ConflictError('errors.benefits.policyHasRequests');
}

export async function setPolicyStatus(
  s: ScopedSession,
  policyId: string,
  status: 'active' | 'closed',
): Promise<void> {
  requirePermission(s, p['benefits.policy.manage']);
  const policy = await lockPolicy(s, policyId);
  if (status === 'active') {
    if (policy.status !== 'draft') throw new ConflictError('errors.benefits.notDraft');
    if ((await versionsOf(s, policyId)).length === 0)
      throw new ConflictError('errors.benefits.noTerms');
  } else {
    if (policy.status !== 'active') throw new ConflictError('errors.benefits.policyNotActive');
    await refuseWhileInUse(s, policyId);
  }
  await s.tx
    .update(benefitPolicies)
    .set({ status, updatedBy: s.actor.userId })
    .where(eq(benefitPolicies.id, policyId));
  await s.audit({
    action: status === 'active' ? 'benefits.policy.activate' : 'benefits.policy.close',
    entityType: AUDIT.policy,
    entityId: policyId,
    before: { status: policy.status },
    after: { status },
  });
}

export async function listPolicies(s: ScopedSession): Promise<PolicyRow[]> {
  requirePermission(s, p['benefits.policy.read']);
  return s.tx
    .select()
    .from(benefitPolicies)
    .where(eq(benefitPolicies.orgId, s.actor.orgId))
    .orderBy(desc(benefitPolicies.periodFrom), asc(benefitPolicies.name));
}

export interface PolicyVersionView {
  id: string;
  effectiveFrom: string;
  covers: CoverRule[];
  deductionStart: string;
  partMonth: string;
  unpaidLeave: string;
  exitCover: string;
  rates: (Rate & { gradeCode: string | null })[];
}

export interface PolicyView {
  policy: PolicyRow;
  versions: PolicyVersionView[];
}

export async function getPolicy(s: ScopedSession, policyId: string): Promise<PolicyView> {
  requirePermission(s, p['benefits.policy.read']);
  const policy = await policyRow(s, policyId);
  const versions = await versionsOf(s, policyId);
  const rates = versions.length
    ? await s.tx
        .select({ rate: benefitPolicyRates, gradeCode: grades.code })
        .from(benefitPolicyRates)
        .leftJoin(grades, eq(grades.id, benefitPolicyRates.gradeId))
        .where(
          inArray(
            benefitPolicyRates.versionId,
            versions.map((v) => v.id),
          ),
        )
    : [];
  return {
    policy,
    versions: versions.map((v) => ({
      id: v.id,
      effectiveFrom: v.effectiveFrom,
      covers: v.covers,
      deductionStart: v.deductionStart,
      partMonth: v.partMonth,
      unpaidLeave: v.unpaidLeave,
      exitCover: v.exitCover,
      rates: rates
        .filter((r) => r.rate.versionId === v.id)
        .map((r) => ({
          gradeId: r.rate.gradeId,
          gradeCode: r.gradeCode,
          memberClass: r.rate.memberClass,
          sumInsuredPaise: r.rate.sumInsuredPaise,
          premiumPaise: r.rate.premiumPaise,
          employeePaise: r.rate.employeePaise,
        })),
    })),
  };
}

/** The grades and legal entities a policy form chooses from. */
export async function policyFormOptions(s: ScopedSession) {
  requirePermission(s, p['benefits.policy.manage']);
  const gradeRows = await s.tx
    .select({ id: grades.id, code: grades.code, rank: grades.rank })
    .from(grades)
    .where(and(eq(grades.orgId, s.actor.orgId), eq(grades.active, true)))
    .orderBy(asc(grades.rank));
  const entities = await s.tx
    .select({ id: legalEntities.id, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId))
    .orderBy(asc(legalEntities.legalName));
  return { grades: gradeRows, entities };
}
