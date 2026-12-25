import { and, asc, eq, isNull, or, gte } from '@solarhr/db/orm';
import {
  learningCertificationTypes,
  learningRequirements,
  learningSettings,
  learningSkills,
  learningTrainings,
  positions,
  positionVersions,
  type TRAINING_CATEGORIES,
} from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { versionInForce } from '@solarhr/module-org';
import { AUDIT } from './constants';
import { audit, orgToday, requireOrgWide } from './context';
import { learningPermissions as p } from './permissions';

export type SettingsRow = typeof learningSettings.$inferSelect;
export type SkillRow = typeof learningSkills.$inferSelect;
export type CertificationTypeRow = typeof learningCertificationTypes.$inferSelect;
export type TrainingRow = typeof learningTrainings.$inferSelect;
export type TrainingCategory = (typeof TRAINING_CATEGORIES)[number];

const manage = (s: ScopedSession) => requireOrgWide(s, p['learning.catalogue.manage']);
const trimmed = (value: string) => value.trim();

/** A name already taken is said so, not a database error. */
async function unique<T>(s: ScopedSession, write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const code = (error as { code?: string; cause?: { code?: string } }).cause?.code;
    if (code === '23505') throw new ConflictError('errors.learning.nameTaken');
    throw error;
  }
}

export async function readSettings(s: ScopedSession): Promise<SettingsRow | null> {
  const [row] = await s.tx
    .select()
    .from(learningSettings)
    .where(eq(learningSettings.orgId, s.actor.orgId));
  return row ?? null;
}

export async function requireSettings(s: ScopedSession): Promise<SettingsRow> {
  const row = await readSettings(s);
  if (!row) throw new ValidationError('errors.learning.notSetUp');
  return row;
}

export interface SettingsInput {
  certReminderDays: number[];
  dueSoonDays: number;
  renewalLeadDays: number;
  overdueRepeatDays: number;
  creditMonths: number;
  skillLevels: string[];
}

export async function updateSettings(s: ScopedSession, input: SettingsInput): Promise<void> {
  manage(s);
  const days = [...new Set(input.certReminderDays)].sort((a, b) => b - a);
  const levels = input.skillLevels.map(trimmed).filter(Boolean);
  if (
    days.some((d) => !Number.isInteger(d) || d < 0) ||
    !Number.isInteger(input.dueSoonDays) ||
    input.dueSoonDays < 0 ||
    !Number.isInteger(input.renewalLeadDays) ||
    input.renewalLeadDays < 0 ||
    !Number.isInteger(input.overdueRepeatDays) ||
    input.overdueRepeatDays < 1 ||
    !Number.isInteger(input.creditMonths) ||
    input.creditMonths < 1 ||
    levels.length < 2
  ) {
    throw new ValidationError('errors.learning.badSettings');
  }
  const values = {
    certReminderDays: days,
    dueSoonDays: input.dueSoonDays,
    renewalLeadDays: input.renewalLeadDays,
    overdueRepeatDays: input.overdueRepeatDays,
    creditMonths: input.creditMonths,
    skillLevels: levels,
  };
  const before = await readSettings(s);
  const [row] = await s.tx
    .insert(learningSettings)
    .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
    .onConflictDoUpdate({
      target: learningSettings.orgId,
      set: { ...values, updatedBy: s.actor.userId, updatedAt: new Date() },
    })
    .returning({ id: learningSettings.id });
  await audit(s, before ? 'update' : 'create', AUDIT.settings, row!.id, { ...values });
}

export async function listSkills(s: ScopedSession): Promise<SkillRow[]> {
  return s.tx
    .select()
    .from(learningSkills)
    .where(eq(learningSkills.orgId, s.actor.orgId))
    .orderBy(asc(learningSkills.category), asc(learningSkills.name));
}

export interface SkillInput {
  id?: string | undefined;
  name: string;
  category: string;
  description: string;
  active: boolean;
}

export async function saveSkill(s: ScopedSession, input: SkillInput): Promise<{ id: string }> {
  manage(s);
  const values = {
    name: trimmed(input.name),
    category: trimmed(input.category),
    description: trimmed(input.description),
    active: input.active,
  };
  if (!values.name) throw new ValidationError('errors.learning.nameRequired');
  const [row] = await unique(s, async () =>
    input.id
      ? s.tx
          .update(learningSkills)
          .set({ ...values, updatedBy: s.actor.userId })
          .where(and(eq(learningSkills.orgId, s.actor.orgId), eq(learningSkills.id, input.id)))
          .returning({ id: learningSkills.id })
      : s.tx
          .insert(learningSkills)
          .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
          .returning({ id: learningSkills.id }),
  );
  if (!row) throw new NotFoundError();
  await audit(s, input.id ? 'update' : 'create', AUDIT.skill, row.id, values);
  return row;
}

export async function listCertificationTypes(s: ScopedSession): Promise<CertificationTypeRow[]> {
  return s.tx
    .select()
    .from(learningCertificationTypes)
    .where(eq(learningCertificationTypes.orgId, s.actor.orgId))
    .orderBy(asc(learningCertificationTypes.name));
}

export interface CertificationTypeInput {
  id?: string | undefined;
  name: string;
  description: string;
  defaultIssuer: string;
  validityMonths: number | null;
  safetyCritical: boolean;
  requiresDocument: boolean;
  active: boolean;
}

export async function saveCertificationType(
  s: ScopedSession,
  input: CertificationTypeInput,
): Promise<{ id: string }> {
  manage(s);
  const { id, ...rest } = input;
  const values = {
    ...rest,
    name: trimmed(rest.name),
    description: trimmed(rest.description),
    defaultIssuer: trimmed(rest.defaultIssuer),
  };
  if (!values.name) throw new ValidationError('errors.learning.nameRequired');
  const [row] = await unique(s, async () =>
    id
      ? s.tx
          .update(learningCertificationTypes)
          .set({ ...values, updatedBy: s.actor.userId })
          .where(
            and(
              eq(learningCertificationTypes.orgId, s.actor.orgId),
              eq(learningCertificationTypes.id, id),
            ),
          )
          .returning({ id: learningCertificationTypes.id })
      : s.tx
          .insert(learningCertificationTypes)
          .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
          .returning({ id: learningCertificationTypes.id }),
  );
  if (!row) throw new NotFoundError();
  await audit(s, id ? 'update' : 'create', AUDIT.certificationType, row.id, values);
  return row;
}

export async function listTrainings(s: ScopedSession): Promise<TrainingRow[]> {
  return s.tx
    .select()
    .from(learningTrainings)
    .where(eq(learningTrainings.orgId, s.actor.orgId))
    .orderBy(asc(learningTrainings.name));
}

export async function findTraining(s: ScopedSession, id: string): Promise<TrainingRow> {
  const [row] = await s.tx
    .select()
    .from(learningTrainings)
    .where(and(eq(learningTrainings.orgId, s.actor.orgId), eq(learningTrainings.id, id)));
  if (!row) throw new NotFoundError();
  return row;
}

export interface TrainingInput {
  id?: string | undefined;
  name: string;
  category: TrainingCategory;
  description: string;
  active: boolean;
}

export async function saveTraining(
  s: ScopedSession,
  input: TrainingInput,
): Promise<{ id: string }> {
  manage(s);
  const values = {
    name: trimmed(input.name),
    category: input.category,
    description: trimmed(input.description),
    active: input.active,
  };
  if (!values.name) throw new ValidationError('errors.learning.nameRequired');
  const [row] = await unique(s, async () =>
    input.id
      ? s.tx
          .update(learningTrainings)
          .set({ ...values, updatedBy: s.actor.userId })
          .where(
            and(eq(learningTrainings.orgId, s.actor.orgId), eq(learningTrainings.id, input.id)),
          )
          .returning({ id: learningTrainings.id })
      : s.tx
          .insert(learningTrainings)
          .values({ orgId: s.actor.orgId, ...values, createdBy: s.actor.userId })
          .returning({ id: learningTrainings.id }),
  );
  if (!row) throw new NotFoundError();
  await audit(s, input.id ? 'update' : 'create', AUDIT.training, row.id, values);
  return row;
}

export interface SeatOption {
  positionId: string;
  code: string;
  title: string;
}

/** Seats that exist today, for the requirement and rule pickers (set-up only). */
export async function seatOptions(s: ScopedSession): Promise<SeatOption[]> {
  manage(s);
  const asOf = await orgToday(s);
  return s.tx
    .select({
      positionId: positions.id,
      code: positions.code,
      title: positionVersions.title,
    })
    .from(positionVersions)
    .innerJoin(positions, eq(positions.id, positionVersions.positionId))
    .where(and(eq(positionVersions.orgId, s.actor.orgId), versionInForce(asOf)))
    .orderBy(asc(positions.code));
}

export interface RequirementView {
  id: string;
  positionId: string;
  positionCode: string;
  positionTitle: string;
  certificationTypeId: string | null;
  skillId: string | null;
  minLevel: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/** Requirements in force today or later. */
export async function listRequirements(s: ScopedSession): Promise<RequirementView[]> {
  const today = await orgToday(s);
  const rows = await s.tx
    .select()
    .from(learningRequirements)
    .where(
      and(
        eq(learningRequirements.orgId, s.actor.orgId),
        or(isNull(learningRequirements.effectiveTo), gte(learningRequirements.effectiveTo, today)),
      ),
    );
  const seats = await s.tx
    .select({ id: positions.id, code: positions.code, title: positionVersions.title })
    .from(positionVersions)
    .innerJoin(positions, eq(positions.id, positionVersions.positionId))
    .where(and(eq(positionVersions.orgId, s.actor.orgId), versionInForce(today)));
  const seat = new Map(seats.map((row) => [row.id, row]));
  return rows
    .map((row) => ({
      id: row.id,
      positionId: row.positionId,
      positionCode: seat.get(row.positionId)?.code ?? '',
      positionTitle: seat.get(row.positionId)?.title ?? '',
      certificationTypeId: row.certificationTypeId,
      skillId: row.skillId,
      minLevel: row.minLevel,
      effectiveFrom: row.effectiveFrom,
      effectiveTo: row.effectiveTo,
    }))
    .sort((a, b) => a.positionCode.localeCompare(b.positionCode));
}

export interface RequirementInput {
  positionId: string;
  certificationTypeId: string | null;
  skillId: string | null;
  minLevel: number | null;
  effectiveFrom: string;
}

export async function addRequirement(
  s: ScopedSession,
  input: RequirementInput,
): Promise<{ id: string }> {
  manage(s);
  if (!input.certificationTypeId === !input.skillId || !input.skillId !== !input.minLevel) {
    throw new ValidationError('errors.learning.badRequirement');
  }
  const [seat] = await s.tx
    .select({ id: positions.id })
    .from(positions)
    .where(and(eq(positions.orgId, s.actor.orgId), eq(positions.id, input.positionId)));
  if (!seat) throw new NotFoundError();
  const open = await s.tx
    .select()
    .from(learningRequirements)
    .where(
      and(
        eq(learningRequirements.orgId, s.actor.orgId),
        eq(learningRequirements.positionId, input.positionId),
        isNull(learningRequirements.effectiveTo),
      ),
    );
  if (
    open.some(
      (r) => r.certificationTypeId === input.certificationTypeId && r.skillId === input.skillId,
    )
  ) {
    throw new ConflictError('errors.learning.requirementExists');
  }
  const [row] = await s.tx
    .insert(learningRequirements)
    .values({ orgId: s.actor.orgId, ...input, createdBy: s.actor.userId })
    .returning({ id: learningRequirements.id });
  await audit(s, 'create', AUDIT.requirement, row!.id, { ...input });
  return row!;
}

/** Ends a requirement today (it stays on record). */
export async function endRequirement(s: ScopedSession, id: string): Promise<void> {
  manage(s);
  const today = await orgToday(s);
  const [row] = await s.tx
    .select()
    .from(learningRequirements)
    .where(and(eq(learningRequirements.orgId, s.actor.orgId), eq(learningRequirements.id, id)));
  if (!row) throw new NotFoundError();
  // One added today and ended today never applied: it ends the day before it starts.
  const last = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  await s.tx
    .update(learningRequirements)
    .set({ effectiveTo: last, updatedBy: s.actor.userId })
    .where(eq(learningRequirements.id, id));
  await audit(s, 'end', AUDIT.requirement, id, { effectiveTo: last });
}
