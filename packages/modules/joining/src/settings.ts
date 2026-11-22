import { and, asc, desc, eq, isNull, lte, or, sql } from '@solarhr/db/orm';
import type { AnyPgColumn } from '@solarhr/db/pg-core';
import {
  departments,
  joiningPlanTemplates,
  joiningPolicies,
  joiningPolicyVersions,
  joiningSettings,
  joiningTaskTemplates,
  roles,
  type Executor,
} from '@solarhr/db';
import { NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { z } from 'zod';
import { conditionSchema } from './applicability';
import { addDays, isClockTime } from './logic';
import { auditSettings, requirePermission, requireStaff, sessionToday } from './context';
import { joiningPermissions as p } from './permissions';

/*
 * The numbers and the templates of joining (data, read at each use): reminder days, the window of
 * the welcome page, the limit on probation, the task templates, the welcome plans and the policy
 * library. A change to a template is a new dated row; the old one ends the day before.
 */

export interface JoiningSettings {
  taskReminderDays: number[];
  policyReminderDays: number[];
  probationReminderDays: number[];
  probationDueSoonDays: number;
  welcomeDaysAfterJoining: number;
  probationMaxTotalMonths: number;
  signingWindowDays: number;
}

export async function loadSettings(ex: Executor, orgId: string): Promise<JoiningSettings> {
  const [row] = await ex.select().from(joiningSettings).where(eq(joiningSettings.orgId, orgId));
  if (!row) throw new NotFoundError('errors.joining.notSetUp');
  return {
    taskReminderDays: row.taskReminderDays,
    policyReminderDays: row.policyReminderDays,
    probationReminderDays: row.probationReminderDays,
    probationDueSoonDays: row.probationDueSoonDays,
    welcomeDaysAfterJoining: row.welcomeDaysAfterJoining,
    probationMaxTotalMonths: row.probationMaxTotalMonths,
    signingWindowDays: row.signingWindowDays,
  };
}

const days = z.array(z.number().int().min(0).max(365)).min(1).max(8);
export const settingsInput = z.strictObject({
  taskReminderDays: days,
  policyReminderDays: days,
  probationReminderDays: days,
  probationDueSoonDays: z.number().int().min(1).max(120),
  welcomeDaysAfterJoining: z.number().int().min(0).max(90),
  probationMaxTotalMonths: z.number().int().min(1).max(60),
  signingWindowDays: z.number().int().min(1).max(365),
});
export type SettingsInput = z.infer<typeof settingsInput>;

export async function updateSettings(s: ScopedSession, raw: unknown): Promise<JoiningSettings> {
  requireStaff(s);
  requirePermission(s, p['joining.settings.manage']);
  const parsed = settingsInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidSettings');
  const input = parsed.data;
  const before = await loadSettings(s.tx, s.actor.orgId);
  await s.tx
    .update(joiningSettings)
    .set({ ...input, updatedBy: s.actor.userId })
    .where(eq(joiningSettings.orgId, s.actor.orgId));
  await auditSettings(
    s,
    'joining.settings.update',
    { fields: Object.keys(input) },
    { ...before },
    { ...input },
  );
  return loadSettings(s.tx, s.actor.orgId);
}

// ------------------------------------------------------------------------------------ templates

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const slug = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9_]{1,59}$/);

export const taskTemplateInput = z.strictObject({
  key: slug,
  title: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).default(''),
  ownerKind: z.enum(['hr', 'reporting_manager', 'role', 'buddy', 'joiner']),
  ownerRoleKey: z.string().trim().max(60).nullish(),
  dueOffsetDays: z.number().int().min(-180).max(180),
  conditions: z.array(conditionSchema).max(12).default([]),
  blocksConversion: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  effectiveFrom: date,
});
export type TaskTemplateInput = z.input<typeof taskTemplateInput>;

export const planItemSchema = z.strictObject({
  when: z.enum(['first_day', 'first_week']),
  time: z.string().refine(isClockTime).nullish(),
  text: z.string().trim().min(2).max(200),
});
export const planTemplateInput = z.strictObject({
  key: slug,
  title: z.string().trim().min(2).max(120),
  departmentId: z.uuid().nullish(),
  locationKind: z.enum(['head_office', 'branch', 'project_site']).nullish(),
  items: z.array(planItemSchema).min(1).max(30),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  effectiveFrom: date,
});
export type PlanTemplateInput = z.input<typeof planTemplateInput>;

export const policyInput = z
  .strictObject({
    key: slug,
    title: z.string().trim().min(2).max(120),
    description: z.string().trim().max(400).default(''),
    kind: z.enum(['document', 'undertaking']),
    requiresAcknowledgement: z.boolean().default(true),
    conditions: z.array(conditionSchema).max(12).default([]),
    timing: z.enum(['before_joining', 'after_joining']),
    dueDaysAfterJoining: z.number().int().min(0).max(365).nullish(),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
    effectiveFrom: date,
  })
  .refine((v) => v.timing === 'before_joining' || v.dueDaysAfterJoining != null, {
    path: ['dueDaysAfterJoining'],
  });
export type PolicyInput = z.input<typeof policyInput>;

type Dated = { id: string; effectiveFrom: string; effectiveTo: string | null };

/** Closes the open row of a key the day before a new one starts; the same start date updates in place. */
function planChange(
  rows: Dated[],
  effectiveFrom: string,
): { update?: string; closeId?: string; closeTo?: string } {
  const same = rows.find((r) => r.effectiveFrom === effectiveFrom);
  if (same) return { update: same.id };
  const open = rows
    .filter((r) => r.effectiveTo === null || r.effectiveTo >= effectiveFrom)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  if (open && open.effectiveFrom > effectiveFrom)
    throw new ValidationError('errors.joining.dateBeforeCurrent');
  return open ? { closeId: open.id, closeTo: addDays(effectiveFrom, -1) } : {};
}

export async function saveTaskTemplate(s: ScopedSession, raw: unknown): Promise<{ id: string }> {
  requireStaff(s);
  requirePermission(s, p['joining.settings.manage']);
  const parsed = taskTemplateInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidTemplate');
  const input = parsed.data;
  if (input.ownerKind === 'role') {
    if (!input.ownerRoleKey) throw new ValidationError('errors.joining.roleRequired');
    const [role] = await s.tx
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, s.actor.orgId), eq(roles.key, input.ownerRoleKey)));
    if (!role) throw new ValidationError('errors.joining.unknownRole');
  }
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select()
    .from(joiningTaskTemplates)
    .where(and(eq(joiningTaskTemplates.orgId, orgId), eq(joiningTaskTemplates.key, input.key)));
  const change = planChange(rows, input.effectiveFrom);
  const values = {
    title: input.title,
    description: input.description,
    ownerKind: input.ownerKind,
    ownerRoleKey: input.ownerKind === 'role' ? (input.ownerRoleKey ?? null) : null,
    dueOffsetDays: input.dueOffsetDays,
    conditions: input.conditions as unknown[],
    blocksConversion: input.blocksConversion,
    sortOrder: input.sortOrder,
    updatedBy: s.actor.userId,
  };
  let id: string;
  if (change.update) {
    await s.tx
      .update(joiningTaskTemplates)
      .set(values)
      .where(eq(joiningTaskTemplates.id, change.update));
    id = change.update;
  } else {
    if (change.closeId)
      await s.tx
        .update(joiningTaskTemplates)
        .set({ effectiveTo: change.closeTo!, updatedBy: s.actor.userId })
        .where(eq(joiningTaskTemplates.id, change.closeId));
    const [row] = await s.tx
      .insert(joiningTaskTemplates)
      .values({
        ...values,
        orgId,
        key: input.key,
        effectiveFrom: input.effectiveFrom,
        createdBy: s.actor.userId,
      })
      .returning({ id: joiningTaskTemplates.id });
    id = row!.id;
  }
  await auditSettings(s, 'joining.template.save', { key: input.key, kind: 'task' });
  return { id };
}

export async function retireTaskTemplate(
  s: ScopedSession,
  input: { key: string; effectiveTo: string },
): Promise<void> {
  requireStaff(s);
  requirePermission(s, p['joining.settings.manage']);
  const [row] = await s.tx
    .select()
    .from(joiningTaskTemplates)
    .where(
      and(
        eq(joiningTaskTemplates.orgId, s.actor.orgId),
        eq(joiningTaskTemplates.key, input.key),
        isNull(joiningTaskTemplates.effectiveTo),
      ),
    );
  if (!row) throw new NotFoundError();
  if (input.effectiveTo < row.effectiveFrom)
    throw new ValidationError('errors.joining.dateBeforeCurrent');
  await s.tx
    .update(joiningTaskTemplates)
    .set({ effectiveTo: input.effectiveTo, updatedBy: s.actor.userId })
    .where(eq(joiningTaskTemplates.id, row.id));
  await auditSettings(s, 'joining.template.retire', { key: input.key, kind: 'task' });
}

export async function savePlanTemplate(s: ScopedSession, raw: unknown): Promise<{ id: string }> {
  requireStaff(s);
  requirePermission(s, p['joining.settings.manage']);
  const parsed = planTemplateInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidTemplate');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select()
    .from(joiningPlanTemplates)
    .where(and(eq(joiningPlanTemplates.orgId, orgId), eq(joiningPlanTemplates.key, input.key)));
  const change = planChange(rows, input.effectiveFrom);
  const values = {
    title: input.title,
    departmentId: input.departmentId ?? null,
    locationKind: input.locationKind ?? null,
    items: input.items as unknown[],
    sortOrder: input.sortOrder,
    updatedBy: s.actor.userId,
  };
  let id: string;
  if (change.update) {
    await s.tx
      .update(joiningPlanTemplates)
      .set(values)
      .where(eq(joiningPlanTemplates.id, change.update));
    id = change.update;
  } else {
    if (change.closeId)
      await s.tx
        .update(joiningPlanTemplates)
        .set({ effectiveTo: change.closeTo!, updatedBy: s.actor.userId })
        .where(eq(joiningPlanTemplates.id, change.closeId));
    const [row] = await s.tx
      .insert(joiningPlanTemplates)
      .values({
        ...values,
        orgId,
        key: input.key,
        effectiveFrom: input.effectiveFrom,
        createdBy: s.actor.userId,
      })
      .returning({ id: joiningPlanTemplates.id });
    id = row!.id;
  }
  await auditSettings(s, 'joining.template.save', { key: input.key, kind: 'plan' });
  return { id };
}

export async function savePolicy(s: ScopedSession, raw: unknown): Promise<{ id: string }> {
  requireStaff(s);
  requirePermission(s, p['joining.policy.manage']);
  const parsed = policyInput.safeParse(raw);
  if (!parsed.success) throw new ValidationError('errors.joining.invalidPolicy');
  const input = parsed.data;
  const orgId = s.actor.orgId;
  const rows = await s.tx
    .select()
    .from(joiningPolicies)
    .where(and(eq(joiningPolicies.orgId, orgId), eq(joiningPolicies.key, input.key)));
  const change = planChange(rows, input.effectiveFrom);
  const values = {
    title: input.title,
    description: input.description,
    kind: input.kind,
    requiresAcknowledgement: input.requiresAcknowledgement,
    conditions: input.conditions as unknown[],
    timing: input.timing,
    dueDaysAfterJoining: input.timing === 'after_joining' ? (input.dueDaysAfterJoining ?? 0) : null,
    sortOrder: input.sortOrder,
    updatedBy: s.actor.userId,
  };
  let id: string;
  if (change.update) {
    await s.tx.update(joiningPolicies).set(values).where(eq(joiningPolicies.id, change.update));
    id = change.update;
  } else {
    if (change.closeId)
      await s.tx
        .update(joiningPolicies)
        .set({ effectiveTo: change.closeTo!, updatedBy: s.actor.userId })
        .where(eq(joiningPolicies.id, change.closeId));
    const [row] = await s.tx
      .insert(joiningPolicies)
      .values({
        ...values,
        orgId,
        key: input.key,
        effectiveFrom: input.effectiveFrom,
        createdBy: s.actor.userId,
      })
      .returning({ id: joiningPolicies.id });
    id = row!.id;
  }
  await auditSettings(s, 'joining.policy.save', { key: input.key });
  return { id };
}

// ------------------------------------------------------------------------------------- reading

const inForce = (t: { effectiveFrom: AnyPgColumn; effectiveTo: AnyPgColumn }, asOf: string) =>
  and(lte(t.effectiveFrom, asOf), or(isNull(t.effectiveTo), sql`${t.effectiveTo} >= ${asOf}`));

export const taskTemplatesAsOf = (ex: Executor, orgId: string, asOf: string) =>
  ex
    .select()
    .from(joiningTaskTemplates)
    .where(and(eq(joiningTaskTemplates.orgId, orgId), inForce(joiningTaskTemplates, asOf)))
    .orderBy(asc(joiningTaskTemplates.sortOrder), asc(joiningTaskTemplates.key));

export const plansAsOf = (ex: Executor, orgId: string, asOf: string) =>
  ex
    .select()
    .from(joiningPlanTemplates)
    .where(and(eq(joiningPlanTemplates.orgId, orgId), inForce(joiningPlanTemplates, asOf)))
    .orderBy(asc(joiningPlanTemplates.sortOrder), asc(joiningPlanTemplates.key));

export const policiesAsOf = (ex: Executor, orgId: string, asOf: string) =>
  ex
    .select()
    .from(joiningPolicies)
    .where(and(eq(joiningPolicies.orgId, orgId), inForce(joiningPolicies, asOf)))
    .orderBy(asc(joiningPolicies.sortOrder), asc(joiningPolicies.key));

/** The version of a policy in force on `asOf`: the newest one that started by then. */
export async function versionInForce(ex: Executor, orgId: string, policyId: string, asOf: string) {
  const [row] = await ex
    .select()
    .from(joiningPolicyVersions)
    .where(
      and(
        eq(joiningPolicyVersions.orgId, orgId),
        eq(joiningPolicyVersions.policyId, policyId),
        lte(joiningPolicyVersions.effectiveFrom, asOf),
      ),
    )
    .orderBy(desc(joiningPolicyVersions.versionNo))
    .limit(1);
  return row ?? null;
}

export interface Configuration {
  today: string;
  settings: JoiningSettings;
  taskTemplates: (typeof joiningTaskTemplates.$inferSelect)[];
  plans: (typeof joiningPlanTemplates.$inferSelect)[];
  roles: { key: string; name: string }[];
  departments: { id: string; name: string }[];
}

/** Everything the settings screen shows, templates in force today. Needs `joining.settings.manage`. */
export async function readConfiguration(s: ScopedSession): Promise<Configuration> {
  requireStaff(s);
  requirePermission(s, p['joining.settings.manage']);
  const orgId = s.actor.orgId;
  const today = await sessionToday(s);
  const roleRows = await s.tx
    .select({ key: roles.key, name: roles.name })
    .from(roles)
    .where(eq(roles.orgId, orgId))
    .orderBy(asc(roles.name));
  const departmentRows = await s.tx
    .select({ id: departments.id, name: departments.name })
    .from(departments)
    .where(eq(departments.orgId, orgId))
    .orderBy(asc(departments.name));
  return {
    today,
    settings: await loadSettings(s.tx, orgId),
    taskTemplates: await taskTemplatesAsOf(s.tx, orgId, today),
    plans: await plansAsOf(s.tx, orgId, today),
    roles: roleRows,
    departments: departmentRows,
  };
}
