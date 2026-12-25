import { and, asc, eq, gte, isNull, lte, or } from '@solarhr/db/orm';
import { leaveTypeVersions, leaveTypes } from '@solarhr/db';
import { ConflictError, ValidationError, type ScopedSession } from '@solarhr/core';
import { LEAVE_CATEGORIES, type LeaveCategory } from './constants';
import { typeVersionsResource, typesResource } from './resources';
import {
  addDays,
  moneyRulesChanged,
  readTypeRules,
  rulesKey,
  typeRulesSchema,
  type TypeRules,
} from './pure';
import type { PersonFacts } from './person';

export type LeaveTypeRow = typeof leaveTypes.$inferSelect;
export type LeaveTypeVersionRow = typeof leaveTypeVersions.$inferSelect;

export interface LeaveTypeView extends LeaveTypeRow {
  /** The version in force on the date asked for; null when none is. */
  version: LeaveTypeVersionRow | null;
}

const covers = (v: { effectiveFrom: string; effectiveTo: string | null }, date: string) =>
  v.effectiveFrom <= date && (v.effectiveTo === null || v.effectiveTo >= date);

/** Leave types with the version in force on `asOf`, in display order. Needs `leave.type.read`. */
export async function listLeaveTypes(
  s: ScopedSession,
  options: { asOf: string; includeInactive?: boolean },
): Promise<LeaveTypeView[]> {
  const types = await s.list(typesResource, {
    where: options.includeInactive ? undefined : eq(leaveTypes.active, true),
    orderBy: [asc(leaveTypes.sortOrder), asc(leaveTypes.code)],
  });
  if (types.length === 0) return [];
  const versions = await s.list(typeVersionsResource, {
    where: and(
      lte(leaveTypeVersions.effectiveFrom, options.asOf),
      or(isNull(leaveTypeVersions.effectiveTo), gte(leaveTypeVersions.effectiveTo, options.asOf)),
    ),
  });
  return types.map((type) => ({
    ...type,
    version: versions.find((v) => v.leaveTypeId === type.id && covers(v, options.asOf)) ?? null,
  }));
}

export async function getLeaveType(
  s: ScopedSession,
  id: string,
  asOf: string,
): Promise<LeaveTypeView> {
  const type = await s.get(typesResource, id);
  const versions = await s.list(typeVersionsResource, {
    where: eq(leaveTypeVersions.leaveTypeId, id),
  });
  return { ...type, version: versions.find((v) => covers(v, asOf)) ?? null };
}

/** Every version of a type, newest first (for the type's history). */
export async function leaveTypeHistory(
  s: ScopedSession,
  id: string,
): Promise<LeaveTypeVersionRow[]> {
  await s.get(typesResource, id);
  return s.list(typeVersionsResource, {
    where: eq(leaveTypeVersions.leaveTypeId, id),
    orderBy: [asc(leaveTypeVersions.effectiveFrom)],
  });
}

export interface SaveLeaveTypeInput {
  /** Omit to create a type. */
  id?: string | undefined;
  code: string;
  name: string;
  category: LeaveCategory;
  active?: boolean | undefined;
  sortOrder?: number | undefined;
  effectiveFrom: string;
  paid: boolean;
  halfDaysAllowed: boolean;
  documentAfterDays: number | null;
  accrues: boolean;
  eligibleGender: 'female' | 'male' | null;
  eligibleEmploymentTypes: string[];
  /** The company's rules for the type; omitted keeps those in force. */
  rules?: TypeRules | undefined;
}

const CODE = /^[A-Z][A-Z0-9_]{0,15}$/;

/** Everything about the input that can be judged without reading what is stored. */
export function checkTypeInput(input: SaveLeaveTypeInput): { code: string; name: string } {
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!CODE.test(code)) throw new ValidationError('errors.leave.badTypeCode');
  if (name.length < 2 || name.length > 80) throw new ValidationError('errors.leave.badTypeName');
  if (!LEAVE_CATEGORIES.includes(input.category))
    throw new ValidationError('errors.leave.badCategory');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.effectiveFrom))
    throw new ValidationError('errors.leave.badDate');
  if (
    input.documentAfterDays !== null &&
    (!Number.isInteger(input.documentAfterDays) || input.documentAfterDays < 0)
  ) {
    throw new ValidationError('errors.leave.badDocumentDays');
  }
  if (input.category === 'unpaid' && input.paid)
    throw new ValidationError('errors.leave.unpaidMustBeUnpaid');
  if (input.rules !== undefined && !typeRulesSchema.safeParse(input.rules).success) {
    throw new ValidationError('errors.leave.badRules');
  }
  const paid = input.rules?.yearEnd?.mode === 'carry' && input.rules.yearEnd.excess === 'encash';
  if (input.category === 'comp_off' && (input.rules?.encashment || paid)) {
    throw new ValidationError('errors.leave.compOffNeverPaid');
  }
  // Credits that lapse on their own are not also closed by a year end.
  if (input.rules?.yearEnd && (input.category === 'comp_off' || input.category === 'rotation')) {
    throw new ValidationError('errors.leave.yearEndNotForExpiring');
  }
  if ((input.rules?.encashment || paid) && !input.rules?.payComponent) {
    throw new ValidationError('errors.leave.noEncashmentComponent');
  }
  return { code, name };
}

/** Whether the change moves balances or money, so that a second person has to approve it. */
export async function needsSecondPerson(
  s: ScopedSession,
  input: SaveLeaveTypeInput,
): Promise<boolean> {
  if (input.rules === undefined) return false;
  const versions = input.id
    ? await s.list(typeVersionsResource, {
        where: eq(leaveTypeVersions.leaveTypeId, input.id),
        orderBy: [asc(leaveTypeVersions.effectiveFrom)],
      })
    : [];
  return moneyRulesChanged(readTypeRules(versions[versions.length - 1]?.rules), input.rules);
}

/**
 * Creates a leave type, or changes one: the change is a new version from `effectiveFrom` that closes
 * the version in force the day before, so earlier requests keep the rules they were made under.
 * Needs `leave.type.manage`. A person cannot save a rule that moves balances or money by themselves
 * (`submitLeaveType`); seeding and the approval itself act as the system.
 */
export async function saveLeaveType(
  s: ScopedSession,
  input: SaveLeaveTypeInput,
): Promise<LeaveTypeView> {
  const { code, name } = checkTypeInput(input);
  if (s.actor.userId && (await needsSecondPerson(s, input))) {
    throw new ValidationError('errors.leave.rulesNeedApproval');
  }

  let type: LeaveTypeRow;
  if (input.id) {
    type = await s.get(typesResource, input.id);
    if (type.category !== input.category) throw new ValidationError('errors.leave.categoryFixed');
    type = await s.update(typesResource, type.id, {
      name,
      active: input.active ?? type.active,
      sortOrder: input.sortOrder ?? type.sortOrder,
    });
  } else {
    const [clash] = await s.tx
      .select({ id: leaveTypes.id })
      .from(leaveTypes)
      .where(and(eq(leaveTypes.orgId, s.actor.orgId), eq(leaveTypes.code, code)));
    if (clash) throw new ConflictError('errors.leave.typeCodeTaken');
    type = await s.create(typesResource, {
      code,
      name,
      category: input.category,
      active: input.active ?? true,
      sortOrder: input.sortOrder ?? 100,
    });
  }

  const versions = await s.list(typeVersionsResource, {
    where: eq(leaveTypeVersions.leaveTypeId, type.id),
    orderBy: [asc(leaveTypeVersions.effectiveFrom)],
  });
  const last = versions[versions.length - 1];
  const rules = input.rules ?? readTypeRules(last?.rules);
  const values = {
    rules: rules as Record<string, unknown>,
    paid: input.paid,
    halfDaysAllowed: input.halfDaysAllowed,
    documentAfterDays: input.documentAfterDays,
    accrues: input.accrues,
    eligibleGender: input.eligibleGender,
    eligibleEmploymentTypes: [...input.eligibleEmploymentTypes].sort(),
  };
  const same =
    last &&
    last.effectiveTo === null &&
    last.paid === values.paid &&
    last.halfDaysAllowed === values.halfDaysAllowed &&
    last.documentAfterDays === values.documentAfterDays &&
    last.accrues === values.accrues &&
    last.eligibleGender === values.eligibleGender &&
    rulesKey(readTypeRules(last.rules)) === rulesKey(rules) &&
    last.eligibleEmploymentTypes.join() === values.eligibleEmploymentTypes.join();
  if (!same) {
    if (last) {
      if (last.effectiveFrom >= input.effectiveFrom) {
        throw new ValidationError('errors.leave.versionNotLater');
      }
      if (last.effectiveTo === null) {
        await s.update(typeVersionsResource, last.id, {
          effectiveTo: addDays(input.effectiveFrom, -1),
        });
      }
    }
    await s.create(typeVersionsResource, {
      leaveTypeId: type.id,
      effectiveFrom: input.effectiveFrom,
      effectiveTo: null,
      ...values,
    });
  }
  return getLeaveType(s, type.id, input.effectiveFrom);
}

/** Why a person cannot take a type (a translation key suffix), or null when they can. */
export function typeIneligibility(
  version: Pick<LeaveTypeVersionRow, 'eligibleGender' | 'eligibleEmploymentTypes'>,
  facts: Pick<PersonFacts, 'gender' | 'employmentType'>,
): 'gender' | 'employmentType' | null {
  if (version.eligibleGender && facts.gender !== version.eligibleGender) return 'gender';
  if (
    version.eligibleEmploymentTypes.length > 0 &&
    (!facts.employmentType || !version.eligibleEmploymentTypes.includes(facts.employmentType))
  ) {
    return 'employmentType';
  }
  return null;
}
