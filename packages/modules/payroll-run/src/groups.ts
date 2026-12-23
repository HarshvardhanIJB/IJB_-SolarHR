import { and, asc, desc, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import { legalEntities, payrollPayGroupVersions, payrollPayGroups } from '@solarhr/db';
import {
  assertEntityOpenOn,
  ConflictError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { AUDIT } from './constants';
import { require_, today } from './context';
import { payrollRunPermissions as p } from './permissions';
import { payGroupVersionsResource, payGroupsResource } from './resources';
import {
  addMonths,
  isDate,
  payDateFor,
  payDateRuleOf,
  payPeriodOf,
  type AttendanceRule,
  type PayDateRule,
} from './pure';

/*
 * Pay groups: one per legal entity (more than one is allowed, narrowed by grade or department), with
 * effective-dated settings: who belongs, how the pay date falls, which attendance period it reads.
 * The pay period is monthly. A change of settings applies from a date and the version in force until
 * then ends the day before; nothing is overwritten.
 */

export type PayGroupRow = typeof payrollPayGroups.$inferSelect;
export type PayGroupVersionRow = typeof payrollPayGroupVersions.$inferSelect;

export interface GroupSettingsInput {
  effectiveFrom: string;
  payDate: PayDateRule;
  attendanceRule: AttendanceRule;
  narrowing?:
    | {
        gradeCodes?: string[] | undefined;
        departmentIds?: string[] | undefined;
        employmentTypes?: string[] | undefined;
      }
    | undefined;
}

export interface PayGroupView extends PayGroupRow {
  entityCode: string;
  entityName: string;
  /** The settings in force today, or the next ones when none are yet. */
  current: PayGroupVersionRow | null;
  versions: PayGroupVersionRow[];
}

function checkSettings(input: GroupSettingsInput) {
  if (!isDate(input.effectiveFrom)) throw new ValidationError('errors.payrollRun.badDate');
  const rule = input.payDate;
  if (
    rule.kind === 'day_of_month' &&
    !(Number.isInteger(rule.day) && rule.day >= 1 && rule.day <= 28)
  )
    throw new ValidationError('errors.payrollRun.badPayDay');
  if (
    rule.kind === 'days_after_end' &&
    !(Number.isInteger(rule.days) && rule.days >= 0 && rule.days <= 60)
  )
    throw new ValidationError('errors.payrollRun.badPayDay');
  if (!['period_ending_in_month', 'period_starting_in_month'].includes(input.attendanceRule))
    throw new ValidationError('errors.payrollRun.badAttendanceRule');
}

const valueOf = (rule: PayDateRule): number | null =>
  rule.kind === 'day_of_month' ? rule.day : rule.kind === 'days_after_end' ? rule.days : null;

/** The pay groups the actor may see, with their settings history. Needs `payroll.group.read`. */
export async function listPayGroups(
  s: ScopedSession,
  options: { now?: Date } = {},
): Promise<PayGroupView[]> {
  require_(s, p['payroll.group.read']);
  const groups = await s.list(payGroupsResource, { orderBy: [asc(payrollPayGroups.code)] });
  if (groups.length === 0) return [];
  const asOf = await today(s, options.now);
  const entities = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId));
  const entity = new Map(entities.map((e) => [e.id, e]));
  const versions = await s.tx
    .select()
    .from(payrollPayGroupVersions)
    .where(eq(payrollPayGroupVersions.orgId, s.actor.orgId))
    .orderBy(desc(payrollPayGroupVersions.effectiveFrom));
  return groups.map((g) => {
    const mine = versions.filter((v) => v.payGroupId === g.id);
    const current =
      mine.find(
        (v) => v.effectiveFrom <= asOf && (v.effectiveTo === null || v.effectiveTo >= asOf),
      ) ??
      mine.filter((v) => v.effectiveFrom > asOf).at(-1) ??
      null;
    return {
      ...g,
      entityCode: entity.get(g.legalEntityId)?.code ?? '',
      entityName: entity.get(g.legalEntityId)?.name ?? '',
      current,
      versions: mine,
    };
  });
}

export async function getPayGroup(s: ScopedSession, payGroupId: string): Promise<PayGroupRow> {
  require_(s, p['payroll.group.read']);
  return s.get(payGroupsResource, payGroupId);
}

/** The settings of a group in force on a date, or null when none cover it. */
export async function settingsOn(
  s: ScopedSession,
  payGroupId: string,
  date: string,
): Promise<PayGroupVersionRow | null> {
  const [row] = await s.tx
    .select()
    .from(payrollPayGroupVersions)
    .where(
      and(
        eq(payrollPayGroupVersions.orgId, s.actor.orgId),
        eq(payrollPayGroupVersions.payGroupId, payGroupId),
        lte(payrollPayGroupVersions.effectiveFrom, date),
        or(
          isNull(payrollPayGroupVersions.effectiveTo),
          gte(payrollPayGroupVersions.effectiveTo, date),
        ),
      ),
    );
  return row ?? null;
}

/** Makes a pay group for a legal entity with its first settings. Needs `payroll.group.manage`. */
export async function createPayGroup(
  s: ScopedSession,
  input: { legalEntityId: string; code: string; name: string; settings: GroupSettingsInput },
): Promise<PayGroupRow> {
  require_(s, p['payroll.group.manage']);
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!/^[A-Z0-9][A-Z0-9_-]{1,29}$/.test(code))
    throw new ValidationError('errors.payrollRun.badGroupCode');
  if (name.length < 2 || name.length > 120)
    throw new ValidationError('errors.payrollRun.badGroupName');
  checkSettings(input.settings);
  await assertEntityOpenOn(
    s.tx,
    s.actor.orgId,
    input.legalEntityId,
    await today(s),
    'errors.payrollRun.entityClosed',
  );
  const [entity] = await s.tx
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, input.legalEntityId)));
  if (!entity) throw new NotFoundError();
  const [clash] = await s.tx
    .select({ id: payrollPayGroups.id })
    .from(payrollPayGroups)
    .where(and(eq(payrollPayGroups.orgId, s.actor.orgId), eq(payrollPayGroups.code, code)));
  if (clash) throw new ConflictError('errors.payrollRun.groupCodeTaken');
  const group = await s.create(payGroupsResource, {
    legalEntityId: input.legalEntityId,
    code,
    name,
    active: true,
  });
  await s.create(payGroupVersionsResource, versionValues(group.id, input.settings));
  return group;
}

function versionValues(payGroupId: string, input: GroupSettingsInput) {
  return {
    payGroupId,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: null,
    narrowing: {
      ...(input.narrowing?.gradeCodes ? { gradeCodes: input.narrowing.gradeCodes } : {}),
      ...(input.narrowing?.departmentIds ? { departmentIds: input.narrowing.departmentIds } : {}),
    },
    payPeriod: 'monthly',
    payDateKind: input.payDate.kind,
    payDateValue: valueOf(input.payDate),
    attendanceRule: input.attendanceRule,
  };
}

/**
 * Settings from a date. The version in force until then ends the day before. Runs already made keep
 * what they were made with: a run records its own pay date and attendance period.
 */
export async function savePayGroupSettings(
  s: ScopedSession,
  input: { payGroupId: string; settings: GroupSettingsInput },
): Promise<PayGroupVersionRow> {
  require_(s, p['payroll.group.manage']);
  checkSettings(input.settings);
  const group = await s.get(payGroupsResource, input.payGroupId);
  const rows = await s.tx
    .select()
    .from(payrollPayGroupVersions)
    .where(
      and(
        eq(payrollPayGroupVersions.orgId, s.actor.orgId),
        eq(payrollPayGroupVersions.payGroupId, group.id),
      ),
    )
    .orderBy(desc(payrollPayGroupVersions.effectiveFrom));
  const latest = rows[0];
  if (latest) {
    if (input.settings.effectiveFrom <= latest.effectiveFrom)
      throw new ConflictError('errors.payrollRun.settingsNotLater');
    if (latest.effectiveTo === null || latest.effectiveTo >= input.settings.effectiveFrom) {
      const day = new Date(`${input.settings.effectiveFrom}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - 1);
      await s.update(payGroupVersionsResource, latest.id, {
        effectiveTo: day.toISOString().slice(0, 10),
      });
    }
  }
  return s.create(payGroupVersionsResource, versionValues(group.id, input.settings));
}

/** Rename or switch a pay group off (no new runs); its runs stay. */
export async function updatePayGroup(
  s: ScopedSession,
  input: { payGroupId: string; name?: string | undefined; active?: boolean | undefined },
): Promise<PayGroupRow> {
  require_(s, p['payroll.group.manage']);
  const patch: { name?: string; active?: boolean } = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length < 2 || name.length > 120)
      throw new ValidationError('errors.payrollRun.badGroupName');
    patch.name = name;
  }
  if (input.active !== undefined) patch.active = input.active;
  return s.update(payGroupsResource, input.payGroupId, patch);
}

/** The next pay month a group has no regular run for yet is chosen by the screen; this gives the calendar of a month. */
export function calendarOf(
  version: PayGroupVersionRow,
  month: string,
): {
  period: { from: string; to: string };
  payDate: string;
} {
  const period = payPeriodOf(month);
  return { period, payDate: payDateFor(payDateRuleOf(version), period) };
}

export const nextMonthOf = (month: string): string => addMonths(month, 1);
export { AUDIT };

/** The legal entities a pay group can be made for. Needs `payroll.group.read`. */
export async function legalEntityOptions(
  s: ScopedSession,
): Promise<{ id: string; code: string; name: string; hasGroup: boolean }[]> {
  require_(s, p['payroll.group.read']);
  const entities = await s.tx
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.active, true)))
    .orderBy(asc(legalEntities.code));
  const groups = await s.tx
    .select({ legalEntityId: payrollPayGroups.legalEntityId })
    .from(payrollPayGroups)
    .where(eq(payrollPayGroups.orgId, s.actor.orgId));
  const have = new Set(groups.map((g) => g.legalEntityId));
  const visible: typeof entities = [];
  for (const e of entities) {
    if (
      await s.allows(payGroupsResource, p['payroll.group.manage'], {
        orgId: s.actor.orgId,
        legalEntityId: e.id,
      })
    )
      visible.push(e);
  }
  return visible.map((e) => ({ ...e, hasGroup: have.has(e.id) }));
}
