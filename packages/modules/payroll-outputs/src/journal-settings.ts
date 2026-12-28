import { eq } from '@solarhr/db/orm';
import { payrollOutputSettings } from '@solarhr/db';
import { ValidationError, type ScopedSession } from '@solarhr/core';
import { AUDIT } from './constants';
import { can, require_ } from './context';
import type { CostBasis } from './pure';

/*
 * How the company books its salary journal (WP-63a): the company's name inside Tally, what a cost
 * centre is, and whether a final settlement is posted with the run or on its own. Company data,
 * kept beside the other output settings.
 */

export const SETTLEMENT_POSTINGS = ['with_run', 'separate'] as const;
export type SettlementPosting = (typeof SETTLEMENT_POSTINGS)[number];
export const COST_BASES = ['as_mapped', 'department', 'site'] as const;

export interface JournalSettings {
  /** Null: the run's legal entity name is written into the file. */
  tallyCompany: string | null;
  costBasis: CostBasis;
  settlementPosting: SettlementPosting;
}

export async function journalSettings(s: ScopedSession): Promise<JournalSettings> {
  const [row] = await s.tx
    .select()
    .from(payrollOutputSettings)
    .where(eq(payrollOutputSettings.orgId, s.actor.orgId));
  return {
    tallyCompany: row?.tallyCompany ?? null,
    costBasis: (row?.journalCostBasis as CostBasis | undefined) ?? 'as_mapped',
    settlementPosting: (row?.settlementPosting as SettlementPosting | undefined) ?? 'with_run',
  };
}

export async function getJournalSettings(s: ScopedSession): Promise<JournalSettings> {
  if (!can(s, 'payroll.mapping.manage')) require_(s, 'payroll.journal.read');
  return journalSettings(s);
}

export async function saveJournalSettings(
  s: ScopedSession,
  input: JournalSettings,
): Promise<JournalSettings> {
  require_(s, 'payroll.mapping.manage');
  const tallyCompany = input.tallyCompany?.trim() || null;
  if (tallyCompany && tallyCompany.length > 120)
    throw new ValidationError('errors.payrollOutputs.tallyCompany');
  if (
    !COST_BASES.includes(input.costBasis) ||
    !SETTLEMENT_POSTINGS.includes(input.settlementPosting)
  )
    throw new ValidationError('errors.payrollOutputs.journalSetting');
  const before = await journalSettings(s);
  const after = {
    tallyCompany,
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
    after: { tallyCompany, costBasis: input.costBasis, settlementPosting: input.settlementPosting },
  });
  return journalSettings(s);
}
