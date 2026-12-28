import { eq } from '@solarhr/db/orm';
import { payrollOutputSettings } from '@solarhr/db';
import { legalEntitiesResource, ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { can, delegated, require_ } from './context';
import type { CostBasis } from './pure';

/*
 * How the company books its salary journal (WP-63a): each legal entity's company name inside
 * Tally, what a cost centre is, and whether a final settlement is posted with the run or on its
 * own. Company data, kept beside the other output settings.
 */

export const SETTLEMENT_POSTINGS = ['with_run', 'separate'] as const;
export type SettlementPosting = (typeof SETTLEMENT_POSTINGS)[number];
export const COST_BASES = ['as_mapped', 'department', 'site'] as const;

export interface JournalSettings {
  /** By legal entity id; an entity without one is written by its legal name. */
  tallyCompanies: Record<string, string>;
  costBasis: CostBasis;
  settlementPosting: SettlementPosting;
}

export async function journalSettings(s: ScopedSession): Promise<JournalSettings> {
  const [row] = await s.tx
    .select()
    .from(payrollOutputSettings)
    .where(eq(payrollOutputSettings.orgId, s.actor.orgId));
  return {
    tallyCompanies: row?.tallyCompanies ?? {},
    costBasis: (row?.journalCostBasis as CostBasis | undefined) ?? 'as_mapped',
    settlementPosting: (row?.settlementPosting as SettlementPosting | undefined) ?? 'with_run',
  };
}

/** The settings and the entities a company name can be given for. */
export interface JournalSettingsView extends JournalSettings {
  entities: { id: string; name: string }[];
}

const entitiesOf = async (s: ScopedSession) =>
  (await delegated(s, ['core.entity.read']).list(legalEntitiesResource))
    .map((e) => ({ id: e.id, name: e.legalName }))
    .sort((a, b) => a.name.localeCompare(b.name));

export async function getJournalSettings(s: ScopedSession): Promise<JournalSettingsView> {
  if (!can(s, 'payroll.mapping.manage')) require_(s, 'payroll.journal.read');
  return { ...(await journalSettings(s)), entities: await entitiesOf(s) };
}

export async function saveJournalSettings(
  s: ScopedSession,
  input: JournalSettings,
): Promise<JournalSettingsView> {
  require_(s, 'payroll.mapping.manage');
  const known = new Set((await entitiesOf(s)).map((e) => e.id));
  const tallyCompanies: Record<string, string> = {};
  for (const [entityId, name] of Object.entries(input.tallyCompanies)) {
    const text = name.trim();
    if (!text) continue;
    if (text.length > 120 || !known.has(entityId))
      throw new ValidationError('errors.payrollOutputs.tallyCompany');
    tallyCompanies[entityId] = text;
  }
  if (
    !COST_BASES.includes(input.costBasis) ||
    !SETTLEMENT_POSTINGS.includes(input.settlementPosting)
  )
    throw new ValidationError('errors.payrollOutputs.journalSetting');
  const before = await journalSettings(s);
  const after = {
    tallyCompanies,
    journalCostBasis: input.costBasis,
    settlementPosting: input.settlementPosting,
  };
  await s.tx
    .insert(payrollOutputSettings)
    // A row made here takes the smallest cost group the cost report assumes without one.
    .values({ orgId: s.actor.orgId, costMinGroup: 1, createdBy: s.actor.userId, ...after })
    .onConflictDoUpdate({
      target: payrollOutputSettings.orgId,
      set: { ...after, updatedBy: s.actor.userId },
    });
  await s.audit({
    action: 'payroll.journal.settings_saved',
    entityType: AUDIT.settings,
    entityId: s.actor.orgId,
    before: { ...before },
    after: {
      tallyCompanies,
      costBasis: input.costBasis,
      settlementPosting: input.settlementPosting,
    },
  });
  return getJournalSettings(s);
}
