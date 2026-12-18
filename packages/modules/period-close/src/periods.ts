import { and, asc, desc, eq, gte, lte } from '@solarhr/db/orm';
import { legalEntities, periodCloseSettings, periodClosePeriods, type Database } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { lockFor, periodsLock } from './locks';
import { require_, trustedSession } from './context';
import { periodClosePermissions as p } from './permissions';
import { periodsResource, settingsResource } from './resources';
import {
  addDays,
  generatePeriods,
  isDate,
  periodContaining,
  type CycleSettings,
  type PeriodSpan,
  type PeriodStatus,
} from './pure';

/*
 * Cycle settings (effective-dated data) and the attendance periods generated from them. A period
 * row exists once somebody needs it (a screen, the payroll run, the reminder job); the dates come
 * from the settings and never change afterwards. A change of the cycle applies only after the last
 * period that already exists, so nothing already generated is ever re-cut.
 */

export type SettingsRow = typeof periodCloseSettings.$inferSelect;
export type PeriodRow = typeof periodClosePeriods.$inferSelect;
export type PeriodWithStatus = PeriodRow & { status: PeriodStatus };

export const toCycle = (row: SettingsRow): CycleSettings => ({
  id: row.id,
  effectiveFrom: row.effectiveFrom,
  effectiveTo: row.effectiveTo,
  startDay: row.startDay,
  cutOffDays: row.cutOffDays,
  reminderDays: row.reminderDays,
});

export interface SettingsView extends SettingsRow {
  entityCode: string;
  entityName: string;
}

/** The cycle of every legal entity, with the history of changes. Needs `period.cycle.read`. */
export async function listCycleSettings(s: ScopedSession): Promise<SettingsView[]> {
  const rows = await s.list(settingsResource, {
    orderBy: [asc(periodCloseSettings.legalEntityId), desc(periodCloseSettings.effectiveFrom)],
  });
  const t = trustedSession(s);
  const entities = await t.tx
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(eq(legalEntities.orgId, s.actor.orgId));
  const by = new Map(entities.map((e) => [e.id, e]));
  return rows.map((row) => ({
    ...row,
    entityCode: by.get(row.legalEntityId)?.code ?? '',
    entityName: by.get(row.legalEntityId)?.name ?? '',
  }));
}

/** The legal entities that have a cycle (or all, for a screen that offers to set one up). Needs `period.period.read`. */
export async function periodEntities(
  s: ScopedSession,
): Promise<{ id: string; code: string; name: string; hasCycle: boolean }[]> {
  require_(s, p['period.period.read']);
  const t = trustedSession(s);
  const entities = await t.tx
    .select({ id: legalEntities.id, code: legalEntities.code, name: legalEntities.legalName })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.active, true)))
    .orderBy(asc(legalEntities.code));
  const settings = await t.tx
    .select({ legalEntityId: periodCloseSettings.legalEntityId })
    .from(periodCloseSettings)
    .where(eq(periodCloseSettings.orgId, s.actor.orgId));
  const have = new Set(settings.map((x) => x.legalEntityId));
  return entities.map((e) => ({ ...e, hasCycle: have.has(e.id) }));
}

export interface SaveCycleInput {
  legalEntityId: string;
  /** The first day the new cycle applies. It must come after every period that already exists. */
  effectiveFrom: string;
  startDay: number;
  cutOffDays: number;
  reminderDays: readonly number[];
}

/**
 * Sets the cycle of a legal entity from a date. The version in force until then ends the day
 * before. Periods that already exist keep their dates: the new cycle starts after the last one.
 */
export async function saveCycleSettings(
  s: ScopedSession,
  input: SaveCycleInput,
): Promise<SettingsRow> {
  require_(s, p['period.cycle.manage']);
  if (!isDate(input.effectiveFrom)) throw new ValidationError('errors.periodClose.badDate');
  if (!Number.isInteger(input.startDay) || input.startDay < 1 || input.startDay > 28)
    throw new ValidationError('errors.periodClose.badStartDay');
  if (!Number.isInteger(input.cutOffDays) || input.cutOffDays < 0 || input.cutOffDays > 60)
    throw new ValidationError('errors.periodClose.badCutOff');
  const reminders = [...new Set(input.reminderDays)].sort((a, b) => b - a);
  if (reminders.some((d) => !Number.isInteger(d) || d < 0 || d > 60))
    throw new ValidationError('errors.periodClose.badReminders');
  const t = trustedSession(s);
  const [entity] = await t.tx
    .select({ id: legalEntities.id })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, s.actor.orgId), eq(legalEntities.id, input.legalEntityId)));
  if (!entity) throw new NotFoundError();

  const [lastPeriod] = await t.tx
    .select({ to: periodClosePeriods.toDate })
    .from(periodClosePeriods)
    .where(
      and(
        eq(periodClosePeriods.orgId, s.actor.orgId),
        eq(periodClosePeriods.legalEntityId, input.legalEntityId),
      ),
    )
    .orderBy(desc(periodClosePeriods.toDate))
    .limit(1);
  if (lastPeriod && input.effectiveFrom <= lastPeriod.to)
    throw new ConflictError('errors.periodClose.cycleBeforePeriods');

  const rows = await t.tx
    .select()
    .from(periodCloseSettings)
    .where(
      and(
        eq(periodCloseSettings.orgId, s.actor.orgId),
        eq(periodCloseSettings.legalEntityId, input.legalEntityId),
      ),
    )
    .orderBy(desc(periodCloseSettings.effectiveFrom));
  const latest = rows[0];
  if (latest) {
    if (input.effectiveFrom <= latest.effectiveFrom)
      throw new ConflictError('errors.periodClose.cycleNotLater');
    if (latest.effectiveTo === null || latest.effectiveTo >= input.effectiveFrom) {
      await s.update(settingsResource, latest.id, {
        effectiveTo: addDays(input.effectiveFrom, -1),
      });
    }
  }
  return s.create(settingsResource, {
    legalEntityId: input.legalEntityId,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: null,
    startDay: input.startDay,
    cutOffDays: input.cutOffDays,
    reminderDays: reminders,
  });
}

async function settingsOf(t: ScopedSession, legalEntityId: string): Promise<SettingsRow[]> {
  return t.tx
    .select()
    .from(periodCloseSettings)
    .where(
      and(
        eq(periodCloseSettings.orgId, t.actor.orgId),
        eq(periodCloseSettings.legalEntityId, legalEntityId),
      ),
    )
    .orderBy(asc(periodCloseSettings.effectiveFrom));
}

/** Generated spans for an entity between two dates, from its settings (no writes). */
export async function generatedSpans(
  t: ScopedSession,
  legalEntityId: string,
  range: { from: string; to: string },
): Promise<PeriodSpan[]> {
  const settings = await settingsOf(t, legalEntityId);
  return generatePeriods(settings.map(toCycle), range);
}

/**
 * Makes sure the periods overlapping a range exist as rows and returns them in order. Idempotent
 * (a period is unique per entity and first day). Runs as the system: reading periods must not need
 * the right to create them.
 */
export async function materialisePeriods(
  t: ScopedSession,
  input: { legalEntityId: string; from: string; to: string },
): Promise<PeriodRow[]> {
  const spans = await generatedSpans(t, input.legalEntityId, input);
  if (spans.length === 0) return [];
  const read = async (from: string) => {
    const [row] = await t.tx
      .select()
      .from(periodClosePeriods)
      .where(
        and(
          eq(periodClosePeriods.orgId, t.actor.orgId),
          eq(periodClosePeriods.legalEntityId, input.legalEntityId),
          eq(periodClosePeriods.fromDate, from),
        ),
      );
    return row ?? null;
  };
  // Nearly every call only reads: when every period exists nothing is locked and nobody waits.
  const found: PeriodRow[] = [];
  for (const span of spans) {
    const row = await read(span.from);
    if (!row) break;
    found.push(row);
  }
  if (found.length === spans.length) return found;
  // Something is missing. Two requests that both find it missing must not both create it: the second
  // waits here until the first has committed, reads again and inserts only what is still missing. The
  // lock is held to the end of the transaction, so a caller that goes through several legal entities
  // does so in a fixed order (sorted by id). The unique index below is the last line of defence.
  await lockFor(t, periodsLock(t.actor.orgId, input.legalEntityId));
  const out: PeriodRow[] = [];
  for (const span of spans) {
    const existing = await read(span.from);
    if (existing) {
      out.push(existing);
      continue;
    }
    const [inserted] = await t.tx
      .insert(periodClosePeriods)
      .values({
        orgId: t.actor.orgId,
        legalEntityId: input.legalEntityId,
        settingsId: span.settingsId,
        fromDate: span.from,
        toDate: span.to,
        cutOffDate: span.cutOffDate,
        status: 'open',
      })
      .onConflictDoNothing({
        target: [
          periodClosePeriods.orgId,
          periodClosePeriods.legalEntityId,
          periodClosePeriods.fromDate,
        ],
      })
      .returning();
    if (!inserted) {
      // Another request made it first: use its row. Only the call that inserts writes the audit entry.
      out.push((await read(span.from))!);
      continue;
    }
    await t.audit({
      action: 'period_close.period.generated',
      entityType: AUDIT.period,
      entityId: inserted.id,
      after: { legalEntityId: input.legalEntityId, from: span.from, to: span.to },
    });
    out.push(inserted);
  }
  return out;
}

/**
 * The periods of a legal entity that overlap `from`..`to`, created on first use, with their state.
 * The payroll run calls this to find the period it pays. Needs `period.period.read`.
 */
export async function periodsFor(
  s: ScopedSession,
  input: { legalEntityId: string; from: string; to: string },
): Promise<PeriodRow[]> {
  require_(s, p['period.period.read']);
  if (!isDate(input.from) || !isDate(input.to) || input.to < input.from)
    throw new ValidationError('errors.periodClose.badRange');
  const t = trustedSession(s);
  await materialisePeriods(t, input);
  return s.list(periodsResource, {
    where: and(
      eq(periodClosePeriods.legalEntityId, input.legalEntityId),
      lte(periodClosePeriods.fromDate, input.to),
      gte(periodClosePeriods.toDate, input.from),
    ),
    orderBy: [asc(periodClosePeriods.fromDate)],
    limit: 200,
  });
}

/** A period by id as organisation data (managers hold no period-read right but see the periods of their own line). */
export async function periodRow(s: ScopedSession, periodId: string): Promise<PeriodRow> {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select()
    .from(periodClosePeriods)
    .where(and(eq(periodClosePeriods.orgId, s.actor.orgId), eq(periodClosePeriods.id, periodId)));
  if (!row) throw new NotFoundError();
  return row;
}

/** One period; NotFoundError when it does not exist or is out of scope. Needs `period.period.read`. */
export async function getPeriod(s: ScopedSession, periodId: string): Promise<PeriodRow> {
  return s.get(periodsResource, periodId);
}

/** The period of an entity that contains a date (created on first use), or null when no cycle covers it. */
export async function periodOn(
  t: ScopedSession,
  legalEntityId: string,
  date: string,
): Promise<PeriodRow | null> {
  const settings = await settingsOf(t, legalEntityId);
  const span = periodContaining(settings.map(toCycle), date);
  if (!span) return null;
  const rows = await materialisePeriods(t, { legalEntityId, from: span.from, to: span.from });
  return rows[0] ?? null;
}

export type { Database };
