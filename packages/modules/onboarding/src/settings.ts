import { z } from 'zod';
import { and, asc, desc, eq, gte, isNull, lte, or, sql } from '@solarhr/db/orm';
import {
  onboardingChecklistItems,
  onboardingInsuranceRules,
  onboardingSettings,
  onboardingTaxHeads,
  onboardingWordings,
  type Executor,
} from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { conditionSchema, parseConditions, type Condition } from './applicability';
import {
  AUDIT,
  FORM_TEMPLATES,
  onboardingPermissions as p,
  WORDING_KINDS,
  type WordingKind,
} from './permissions';
import { requirePermission, requireStaff, sessionToday } from './context';
import { proposeConfirmation, redrawUnsigned, withdrawConfirmations } from './kit/reveals';
import { addDays } from './state';
import { SECTION_KEYS } from './steps';

/*
 * What HR can change without a release (ONB-02): the checklist, the wording of consents, the heads
 * of the tax declaration, who may be covered by insurance, and the numbers (days to follow, reminder
 * lead times, the first month of the financial year, the age of majority). Everything that changes
 * over time is an effective-dated row: a change closes the row in force the day before and opens a
 * new one, so a case opened last month keeps the checklist it was given.
 */

export type SettingsRow = typeof onboardingSettings.$inferSelect;
export type ChecklistRow = typeof onboardingChecklistItems.$inferSelect;
export type WordingRow = typeof onboardingWordings.$inferSelect;
export type TaxHeadRow = typeof onboardingTaxHeads.$inferSelect;
export type InsuranceRuleRow = typeof onboardingInsuranceRules.$inferSelect;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'errors.onboarding.badDate');

// -------------------------------------------------------------------------------------- numbers

type Statutory = keyof typeof FORM_TEMPLATES;
const STATUTORY_KINDS = Object.keys(FORM_TEMPLATES) as [Statutory, ...Statutory[]];

export const settingsInput = z.strictObject({
  toFollowDays: z.number().int().min(1).max(365),
  dueDaysBeforeJoining: z.number().int().min(0).max(60),
  reminderDays: z.array(z.number().int().min(0).max(60)).min(1).max(5),
  fyStartMonth: z.number().int().min(1).max(12),
  minorAgeYears: z.number().int().min(1).max(25),
  /** The statutory layouts the company's lawyer has confirmed. Left out, they stay as they were. */
  confirmedForms: z.array(z.enum(STATUTORY_KINDS)).max(STATUTORY_KINDS.length).optional(),
});
export type SettingsInput = z.input<typeof settingsInput>;

export async function loadSettings(ex: Executor, orgId: string): Promise<SettingsRow> {
  const [row] = await ex
    .select()
    .from(onboardingSettings)
    .where(eq(onboardingSettings.orgId, orgId));
  if (!row) throw new NotFoundError('errors.onboarding.noSettings');
  return row;
}

export async function readSettings(s: ScopedSession): Promise<SettingsRow> {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.read']);
  return loadSettings(s.tx, s.actor.orgId);
}

/** Changes the numbers onboarding uses (data; every use reads them afresh). */
export async function updateSettings(s: ScopedSession, raw: SettingsInput): Promise<SettingsRow> {
  const userId = requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
  const parsed = settingsInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.onboarding.invalidSettings');
  const days = [...new Set(parsed.data.reminderDays)].sort((a, b) => b - a);
  const before = await loadSettings(s.tx, s.actor.orgId);
  // Taking a layout's confirmation back only adds caution and happens now; confirming one waits
  // for a second person.
  const asked = parsed.data.confirmedForms;
  const kept = asked ? before.confirmedForms.filter((k) => (asked as string[]).includes(k)) : null;
  const added = (asked ?? []).filter((kind) => !before.confirmedForms.includes(kind));
  const removed = before.confirmedForms.filter((kind) => kept && !kept.includes(kind));
  const changes = { ...parsed.data, ...(kept ? { confirmedForms: kept } : {}) };
  const [row] = await s.tx
    .update(onboardingSettings)
    .set({ ...changes, reminderDays: days, updatedBy: userId })
    .where(eq(onboardingSettings.orgId, s.actor.orgId))
    .returning();
  await proposeConfirmation(s, added);
  if (asked) await withdrawConfirmations(s, asked);
  await redrawUnsigned(s, removed as Statutory[]);
  await s.audit({
    action: 'onboarding.settings.update',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    before: {
      toFollowDays: before.toFollowDays,
      dueDaysBeforeJoining: before.dueDaysBeforeJoining,
      reminderDays: before.reminderDays,
      fyStartMonth: before.fyStartMonth,
      minorAgeYears: before.minorAgeYears,
      confirmedForms: before.confirmedForms,
    },
    after: { ...changes, reminderDays: days, confirmedForms: row!.confirmedForms },
  });
  return row!;
}

// ------------------------------------------------------------------------------------ checklist

const FILE_KINDS = ['pdf', 'image'] as const;
export const checklistItemInput = z.strictObject({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, 'errors.onboarding.badKey'),
  label: z.string().trim().min(2).max(120),
  hint: z.string().trim().max(300).default(''),
  category: z.enum(['identity', 'education', 'employment', 'statutory', 'other']).default('other'),
  relatesTo: z.enum(SECTION_KEYS).nullable().default(null),
  mandatory: z.boolean(),
  documentTypeKey: z.string().trim().min(2).max(60),
  fileKinds: z.array(z.enum(FILE_KINDS)).min(1).max(2),
  originalRequired: z.boolean().default(false),
  toFollowAllowed: z.boolean().default(false),
  conditions: z.array(conditionSchema).max(12).default([]),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  effectiveFrom: isoDate,
});
export type ChecklistItemInput = z.input<typeof checklistItemInput>;

/** The checklist items in force on a date (the row of each key whose dates cover it). */
export async function checklistAsOf(
  ex: Executor,
  orgId: string,
  date: string,
): Promise<ChecklistRow[]> {
  return ex
    .select()
    .from(onboardingChecklistItems)
    .where(
      and(
        eq(onboardingChecklistItems.orgId, orgId),
        lte(onboardingChecklistItems.effectiveFrom, date),
        or(
          isNull(onboardingChecklistItems.effectiveTo),
          gte(onboardingChecklistItems.effectiveTo, date),
        ),
      ),
    )
    .orderBy(asc(onboardingChecklistItems.sortOrder), asc(onboardingChecklistItems.label));
}

export type ChecklistEntry = Omit<ChecklistRow, 'conditions'> & { conditions: Condition[] };

export interface ChecklistOverview {
  today: string;
  /** In force today. */
  current: ChecklistEntry[];
  /** Starting later than today. */
  upcoming: ChecklistEntry[];
  /** Closed before today (the history of what the checklist was). */
  past: ChecklistEntry[];
}

export async function readChecklist(s: ScopedSession): Promise<ChecklistOverview> {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.read']);
  const today = await sessionToday(s);
  const rows = await s.tx
    .select()
    .from(onboardingChecklistItems)
    .where(eq(onboardingChecklistItems.orgId, s.actor.orgId))
    .orderBy(
      asc(onboardingChecklistItems.sortOrder),
      asc(onboardingChecklistItems.key),
      desc(onboardingChecklistItems.effectiveFrom),
    );
  const typed = rows.map((r) => ({ ...r, conditions: parseConditions(r.conditions) }));
  return {
    today,
    current: typed.filter(
      (r) => r.effectiveFrom <= today && (r.effectiveTo === null || r.effectiveTo >= today),
    ),
    upcoming: typed.filter((r) => r.effectiveFrom > today),
    past: typed.filter((r) => r.effectiveTo !== null && r.effectiveTo < today),
  };
}

/**
 * Adds or changes a checklist item from a date. The row in force is closed the day before; a change
 * with the same start date corrects that row in place. Cases that already exist keep their items.
 */
export async function saveChecklistItem(s: ScopedSession, raw: ChecklistItemInput) {
  const userId = requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
  const parsed = checklistItemInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.onboarding.invalidChecklistItem');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const open = await s.tx
    .select()
    .from(onboardingChecklistItems)
    .where(
      and(
        eq(onboardingChecklistItems.orgId, orgId),
        eq(onboardingChecklistItems.key, input.key),
        isNull(onboardingChecklistItems.effectiveTo),
      ),
    );
  const [latest] = await s.tx
    .select()
    .from(onboardingChecklistItems)
    .where(
      and(eq(onboardingChecklistItems.orgId, orgId), eq(onboardingChecklistItems.key, input.key)),
    )
    .orderBy(desc(onboardingChecklistItems.effectiveFrom))
    .limit(1);
  if (latest && latest.effectiveFrom > input.effectiveFrom)
    throw new ValidationError('errors.onboarding.checklistDate');
  const values = {
    label: input.label,
    hint: input.hint,
    category: input.category,
    relatesTo: input.relatesTo,
    mandatory: input.mandatory,
    documentTypeKey: input.documentTypeKey,
    fileKinds: input.fileKinds,
    originalRequired: input.originalRequired,
    toFollowAllowed: input.toFollowAllowed,
    conditions: input.conditions as unknown[],
    sortOrder: input.sortOrder,
  };
  let id: string;
  const same = open.find((r) => r.effectiveFrom === input.effectiveFrom);
  if (same) {
    await s.tx
      .update(onboardingChecklistItems)
      .set({ ...values, updatedBy: userId })
      .where(eq(onboardingChecklistItems.id, same.id));
    id = same.id;
  } else {
    for (const row of open) {
      await s.tx
        .update(onboardingChecklistItems)
        .set({ effectiveTo: addDays(input.effectiveFrom, -1), updatedBy: userId })
        .where(eq(onboardingChecklistItems.id, row.id));
    }
    const [row] = await s.tx
      .insert(onboardingChecklistItems)
      .values({
        ...values,
        orgId,
        key: input.key,
        effectiveFrom: input.effectiveFrom,
        createdBy: userId,
        updatedBy: userId,
      })
      .returning({ id: onboardingChecklistItems.id });
    id = row!.id;
  }
  await s.audit({
    action: 'onboarding.checklist.save',
    entityType: AUDIT.checklist,
    entityId: id,
    metadata: {
      key: input.key,
      effectiveFrom: input.effectiveFrom,
      mandatory: input.mandatory,
      change: open.length > 0 ? 'changed' : 'added',
    },
  });
  return { id };
}

/** Stops asking for an item from a date (the row stays as history). */
export async function retireChecklistItem(
  s: ScopedSession,
  input: { key: string; effectiveTo: string },
) {
  const userId = requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
  const parsed = isoDate.safeParse(input.effectiveTo);
  if (!parsed.success) throw new ValidationError('errors.onboarding.badDate');
  const [row] = await s.tx
    .select()
    .from(onboardingChecklistItems)
    .where(
      and(
        eq(onboardingChecklistItems.orgId, s.actor.orgId),
        eq(onboardingChecklistItems.key, input.key),
        isNull(onboardingChecklistItems.effectiveTo),
      ),
    );
  if (!row) throw new NotFoundError();
  if (input.effectiveTo < row.effectiveFrom) throw new ValidationError('errors.onboarding.badDate');
  await s.tx
    .update(onboardingChecklistItems)
    .set({ effectiveTo: input.effectiveTo, updatedBy: userId })
    .where(eq(onboardingChecklistItems.id, row.id));
  await s.audit({
    action: 'onboarding.checklist.retire',
    entityType: AUDIT.checklist,
    entityId: row.id,
    metadata: { key: input.key, effectiveTo: input.effectiveTo },
  });
}

// ------------------------------------------------------------------------------------ wordings

export const wordingInput = z.strictObject({
  kind: z.enum(WORDING_KINDS),
  version: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{1,20}$/, 'errors.onboarding.invalidWording'),
  title: z.string().trim().min(3).max(120),
  body: z.string().trim().min(20).max(6000),
  effectiveFrom: isoDate,
});
export type WordingInput = z.input<typeof wordingInput>;

/** The wording in force for a kind on a date (the latest started). */
export async function wordingAsOf(
  ex: Executor,
  orgId: string,
  kind: WordingKind,
  date: string,
): Promise<WordingRow> {
  const [row] = await ex
    .select()
    .from(onboardingWordings)
    .where(
      and(
        eq(onboardingWordings.orgId, orgId),
        eq(onboardingWordings.kind, kind),
        lte(onboardingWordings.effectiveFrom, date),
        or(isNull(onboardingWordings.effectiveTo), gte(onboardingWordings.effectiveTo, date)),
      ),
    )
    .orderBy(desc(onboardingWordings.effectiveFrom))
    .limit(1);
  if (!row) throw new NotFoundError('errors.onboarding.noWording');
  return row;
}

export async function listWordings(s: ScopedSession): Promise<WordingRow[]> {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.read']);
  return s.tx
    .select()
    .from(onboardingWordings)
    .where(eq(onboardingWordings.orgId, s.actor.orgId))
    .orderBy(asc(onboardingWordings.kind), desc(onboardingWordings.effectiveFrom));
}

/** Adds a new version of a wording from a date; the one in force ends the day before. Old text never changes. */
export async function addWording(s: ScopedSession, raw: WordingInput): Promise<{ id: string }> {
  const userId = requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
  const parsed = wordingInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.onboarding.invalidWording');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const [dup] = await s.tx
    .select({ id: onboardingWordings.id })
    .from(onboardingWordings)
    .where(
      and(
        eq(onboardingWordings.orgId, orgId),
        eq(onboardingWordings.kind, input.kind),
        eq(onboardingWordings.version, input.version),
      ),
    );
  if (dup) throw new ValidationError('errors.onboarding.wordingVersionExists');
  await s.tx
    .update(onboardingWordings)
    .set({ effectiveTo: addDays(input.effectiveFrom, -1), updatedBy: userId })
    .where(
      and(
        eq(onboardingWordings.orgId, orgId),
        eq(onboardingWordings.kind, input.kind),
        isNull(onboardingWordings.effectiveTo),
        sql`${onboardingWordings.effectiveFrom} < ${input.effectiveFrom}`,
      ),
    );
  const [row] = await s.tx
    .insert(onboardingWordings)
    .values({ ...input, orgId, createdBy: userId, updatedBy: userId })
    .returning({ id: onboardingWordings.id });
  await s.audit({
    action: 'onboarding.wording.add',
    entityType: AUDIT.settings,
    entityId: row!.id,
    metadata: { kind: input.kind, version: input.version, effectiveFrom: input.effectiveFrom },
  });
  return { id: row!.id };
}

// ----------------------------------------------------------------------------- tax heads, cover

export async function taxHeadsAsOf(
  ex: Executor,
  orgId: string,
  date: string,
): Promise<TaxHeadRow[]> {
  return ex
    .select()
    .from(onboardingTaxHeads)
    .where(
      and(
        eq(onboardingTaxHeads.orgId, orgId),
        lte(onboardingTaxHeads.effectiveFrom, date),
        or(isNull(onboardingTaxHeads.effectiveTo), gte(onboardingTaxHeads.effectiveTo, date)),
      ),
    )
    .orderBy(asc(onboardingTaxHeads.sortOrder), asc(onboardingTaxHeads.label));
}

export async function insuranceRulesAsOf(
  ex: Executor,
  orgId: string,
  date: string,
): Promise<InsuranceRuleRow[]> {
  return ex
    .select()
    .from(onboardingInsuranceRules)
    .where(
      and(
        eq(onboardingInsuranceRules.orgId, orgId),
        lte(onboardingInsuranceRules.effectiveFrom, date),
        or(
          isNull(onboardingInsuranceRules.effectiveTo),
          gte(onboardingInsuranceRules.effectiveTo, date),
        ),
      ),
    )
    .orderBy(asc(onboardingInsuranceRules.label));
}

export const taxHeadInput = z.strictObject({
  key: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, 'errors.onboarding.badKey'),
  label: z.string().trim().min(2).max(120),
  hint: z.string().trim().max(300).default(''),
  regimes: z.array(z.string().trim().min(2).max(20)).min(1).max(5),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  effectiveFrom: isoDate,
});
export type TaxHeadInput = z.input<typeof taxHeadInput>;

export async function saveTaxHead(s: ScopedSession, raw: TaxHeadInput): Promise<{ id: string }> {
  const userId = requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
  const parsed = taxHeadInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.onboarding.invalidTaxHead');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  await s.tx
    .update(onboardingTaxHeads)
    .set({ effectiveTo: addDays(input.effectiveFrom, -1), updatedBy: userId })
    .where(
      and(
        eq(onboardingTaxHeads.orgId, orgId),
        eq(onboardingTaxHeads.key, input.key),
        isNull(onboardingTaxHeads.effectiveTo),
        sql`${onboardingTaxHeads.effectiveFrom} < ${input.effectiveFrom}`,
      ),
    );
  const [row] = await s.tx
    .insert(onboardingTaxHeads)
    .values({ ...input, orgId, createdBy: userId, updatedBy: userId })
    .onConflictDoUpdate({
      target: [onboardingTaxHeads.orgId, onboardingTaxHeads.key, onboardingTaxHeads.effectiveFrom],
      set: {
        label: input.label,
        hint: input.hint,
        regimes: input.regimes,
        sortOrder: input.sortOrder,
        updatedBy: userId,
      },
    })
    .returning({ id: onboardingTaxHeads.id });
  await s.audit({
    action: 'onboarding.tax_head.save',
    entityType: AUDIT.settings,
    entityId: row!.id,
    metadata: { key: input.key, effectiveFrom: input.effectiveFrom },
  });
  return { id: row!.id };
}

export const insuranceRuleInput = z.strictObject({
  relation: z
    .string()
    .trim()
    .regex(/^[a-z][a-z_ ]{1,30}$/, 'errors.onboarding.badKey'),
  label: z.string().trim().min(2).max(80),
  maxAgeYears: z.number().int().min(1).max(120).nullable().default(null),
  maxCount: z.number().int().min(1).max(20).nullable().default(null),
  effectiveFrom: isoDate,
});
export type InsuranceRuleInput = z.input<typeof insuranceRuleInput>;

export async function saveInsuranceRule(
  s: ScopedSession,
  raw: InsuranceRuleInput,
): Promise<{ id: string }> {
  const userId = requireStaff(s);
  requirePermission(s, p['onboarding.settings.manage']);
  const parsed = insuranceRuleInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.onboarding.invalidInsuranceRule');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  await s.tx
    .update(onboardingInsuranceRules)
    .set({ effectiveTo: addDays(input.effectiveFrom, -1), updatedBy: userId })
    .where(
      and(
        eq(onboardingInsuranceRules.orgId, orgId),
        eq(onboardingInsuranceRules.relation, input.relation),
        isNull(onboardingInsuranceRules.effectiveTo),
        sql`${onboardingInsuranceRules.effectiveFrom} < ${input.effectiveFrom}`,
      ),
    );
  const [row] = await s.tx
    .insert(onboardingInsuranceRules)
    .values({ ...input, orgId, createdBy: userId, updatedBy: userId })
    .onConflictDoUpdate({
      target: [
        onboardingInsuranceRules.orgId,
        onboardingInsuranceRules.relation,
        onboardingInsuranceRules.effectiveFrom,
      ],
      set: {
        label: input.label,
        maxAgeYears: input.maxAgeYears,
        maxCount: input.maxCount,
        updatedBy: userId,
      },
    })
    .returning({ id: onboardingInsuranceRules.id });
  await s.audit({
    action: 'onboarding.insurance_rule.save',
    entityType: AUDIT.settings,
    entityId: row!.id,
    metadata: { relation: input.relation, effectiveFrom: input.effectiveFrom },
  });
  return { id: row!.id };
}

/** Everything the settings screen shows, in one read. */
export async function readConfiguration(s: ScopedSession) {
  requireStaff(s);
  requirePermission(s, p['onboarding.case.read']);
  const today = await sessionToday(s);
  const settings = await loadSettings(s.tx, s.actor.orgId);
  const checklist = await readChecklist(s);
  const wordings = await listWordings(s);
  const heads = await taxHeadsAsOf(s.tx, s.actor.orgId, today);
  const rules = await insuranceRulesAsOf(s.tx, s.actor.orgId, today);
  return { today, settings, checklist, wordings, taxHeads: heads, insuranceRules: rules };
}
