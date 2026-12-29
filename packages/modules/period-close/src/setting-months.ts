import { eq } from '@solarhr/db/orm';
import { legalEntities, periodCloseSettings } from '@solarhr/db';
import type { ScopedSession } from '@solarhr/core';
import { toCycle } from './periods';
import { periodContaining, type CycleSettings } from './pure';
import { addDays } from './pure/dates';

/** The cycle of a legal entity, or of the first entity that has one. */
async function cycleOf(t: ScopedSession, legalEntityId?: string): Promise<CycleSettings[]> {
  const rows = await t.tx
    .select()
    .from(periodCloseSettings)
    .where(eq(periodCloseSettings.orgId, t.actor.orgId))
    .orderBy(periodCloseSettings.legalEntityId);
  const entity = legalEntityId ?? rows[0]?.legalEntityId;
  return rows.filter((r) => r.legalEntityId === entity).map(toCycle);
}

/** The first day of the pay period holding a date; the date itself where there is no cycle. */
export async function periodStartOn(
  t: ScopedSession,
  date: string,
  legalEntityId?: string,
): Promise<string> {
  return periodContaining(await cycleOf(t, legalEntityId), date)?.from ?? date;
}

export interface SettingMonths {
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
}

/**
 * The same for each company with a cycle of its own: one entry with no name where they all agree.
 */
export async function settingMonthsByCompany(
  t: ScopedSession,
  approvedOn: string,
): Promise<(SettingMonths & { company: string | null })[]> {
  const companies = await t.tx
    .selectDistinct({ id: legalEntities.id, name: legalEntities.legalName })
    .from(periodCloseSettings)
    .innerJoin(legalEntities, eq(legalEntities.id, periodCloseSettings.legalEntityId))
    .where(eq(periodCloseSettings.orgId, t.actor.orgId))
    .orderBy(legalEntities.legalName);
  const found: (SettingMonths & { company: string })[] = [];
  for (const { id, name } of companies) {
    const months = await settingMonths(t, approvedOn, id);
    if (months) found.push({ ...months, company: name });
  }
  const distinct = new Set(found.map(({ company: _company, ...m }) => JSON.stringify(m)));
  return distinct.size === 1 ? [{ ...found[0]!, company: null }] : found;
}

/**
 * The months a setting approved on a day changes between: the first period starting on or after it,
 * and the period before, the last the previous choices apply to. Null without a cycle.
 */
export async function settingMonths(
  t: ScopedSession,
  approvedOn: string,
  legalEntityId?: string,
): Promise<SettingMonths | null> {
  const cycle = await cycleOf(t, legalEntityId);
  const holding = periodContaining(cycle, approvedOn);
  if (!holding) return null;
  const first =
    holding.from === approvedOn ? holding : periodContaining(cycle, addDays(holding.to, 1));
  const previous = first && periodContaining(cycle, addDays(first.from, -1));
  if (!first) return null;
  return {
    from: first.from,
    to: first.to,
    previousFrom: previous?.from ?? addDays(first.from, -1),
    previousTo: addDays(first.from, -1),
  };
}
