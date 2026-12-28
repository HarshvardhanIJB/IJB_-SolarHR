import { and, eq, inArray, isNotNull } from '@solarhr/db/orm';
import {
  familyMembers,
  onboardingCases,
  onboardingInsurance,
  onboardingItems,
  onboardingTax,
} from '@solarhr/db';
import {
  AccessDeniedError,
  getFieldCipher,
  hasPermission,
  revealPermission,
  type ScopedSession,
} from '@solarhr/core';
import { onboardingCasesResource, requirePermission } from './context';
import { onboardingPermissions as p, TAX_HEADS_PURPOSE, TAX_PREVIOUS_PURPOSE } from './permissions';
import { taxYearAt, type JoiningTaxDeclaration, type TaxYear } from './sections-misc';

/*
 * What later packages read from a joiner's onboarding without asking the candidate again: the tax
 * declaration (for the tax package) and the insurance election (for benefits). Both need the case in
 * the reader's scope; the tax amounts are as sensitive as pay, so they need the salary reveal
 * permission and every read writes an audit row first.
 */

async function caseOfPerson(s: ScopedSession, personId: string) {
  requirePermission(s, p['onboarding.case.read']);
  const scope = await s.where(onboardingCasesResource, p['onboarding.case.read']);
  const [row] = await s.tx
    .select()
    .from(onboardingCases)
    .where(and(scope, eq(onboardingCases.personId, personId)));
  return row ?? null;
}

async function itemStatus(s: ScopedSession, caseId: string, key: string): Promise<string | null> {
  const [item] = await s.tx
    .select({ status: onboardingItems.status })
    .from(onboardingItems)
    .where(and(eq(onboardingItems.caseId, caseId), eq(onboardingItems.key, key)));
  return item?.status ?? null;
}

/**
 * The tax regime, the declared amounts by head and the income from an earlier employer of someone
 * who is joining (paise, as bigint). No tax is computed here. Null when the person has no case or
 * has not declared yet. Needs `onboarding.case.read` in scope and `sensitive.salary.reveal`; the
 * read is audited with a reason before any amount is opened.
 */
export async function joiningTaxDeclaration(
  s: ScopedSession,
  personId: string,
  /** `unseen`: the amounts go to no person, so no "reveal" is written (see the settlement recount). */
  options: { reason?: string; unseen?: boolean } = {},
): Promise<JoiningTaxDeclaration | null> {
  const row = await caseOfPerson(s, personId);
  if (!row) return null;
  if (!hasPermission(s.actor, revealPermission('salary'))) throw new AccessDeniedError();
  const [tax] = await s.tx.select().from(onboardingTax).where(eq(onboardingTax.caseId, row.id));
  if (!tax || !tax.regime) return null;
  if (!options.unseen)
    await s.audit({
      action: 'reveal',
      entityType: 'onboarding.tax',
      entityId: row.id,
      metadata: {
        field: 'taxDeclaration',
        reason: options.reason ?? 'Joining tax declaration read for tax set-up',
      },
    });
  const cipher = getFieldCipher();
  const orgId = s.actor.orgId;
  const heads = tax.headsEnc
    ? (JSON.parse(
        await cipher.decrypt(tax.headsEnc, { orgId, purpose: TAX_HEADS_PURPOSE }),
      ) as Record<string, string>)
    : {};
  const previous = tax.previousEnc
    ? (JSON.parse(
        await cipher.decrypt(tax.previousEnc, { orgId, purpose: TAX_PREVIOUS_PURPOSE }),
      ) as {
        income: string;
        taxDeducted: string;
      })
    : null;
  return {
    personId,
    caseId: row.id,
    joiningDate: row.joiningDate,
    taxYear: await taxYearAt(s, row.joiningDate),
    regime: tax.regime,
    regimeAsOf: tax.regimeAsOf,
    heads: Object.fromEntries(Object.entries(heads).map(([k, v]) => [k, BigInt(v)])),
    joinsMidYear: (row.facts as { joinsMidYear?: boolean }).joinsMidYear === true,
    previousEmployer: previous
      ? {
          name: tax.previousEmployerName,
          incomePaise: BigInt(previous.income),
          taxDeductedPaise: BigInt(previous.taxDeducted),
        }
      : null,
    accepted: (await itemStatus(s, row.id, 'tax')) === 'accepted',
  };
}

/**
 * The tax year of each person's joining tax declaration (by the income-tax pack on their joining
 * date), without any amount: for the payroll run's checks. People with no declared regime are left
 * out. Needs `onboarding.case.read` in scope; nothing is revealed, so nothing is audited.
 */
export async function joiningDeclarationYears(
  s: ScopedSession,
  personIds: readonly string[],
): Promise<Map<string, TaxYear | null>> {
  const out = new Map<string, TaxYear | null>();
  if (personIds.length === 0) return out;
  requirePermission(s, p['onboarding.case.read']);
  const scope = await s.where(onboardingCasesResource, p['onboarding.case.read']);
  const rows = await s.tx
    .select({ personId: onboardingCases.personId, joiningDate: onboardingCases.joiningDate })
    .from(onboardingCases)
    .innerJoin(onboardingTax, eq(onboardingTax.caseId, onboardingCases.id))
    .where(
      and(
        scope,
        inArray(onboardingCases.personId, [...personIds]),
        isNotNull(onboardingTax.regime),
      ),
    );
  const years = new Map<string, TaxYear | null>();
  for (const row of rows) {
    if (!years.has(row.joiningDate))
      years.set(row.joiningDate, await taxYearAt(s, row.joiningDate));
    out.set(row.personId, years.get(row.joiningDate)!);
  }
  return out;
}

export interface InsuranceElection {
  personId: string;
  caseId: string;
  coverSelf: boolean;
  covered: {
    familyMemberId: string;
    fullName: string;
    relation: string;
    dateOfBirth: string | null;
  }[];
  nominee: { name: string | null; relation: string | null };
  /** HR has accepted the election. */
  accepted: boolean;
}

/** Who the joiner chose to cover and their nominee (no policy and no premium). Null when nothing was chosen. */
export async function insuranceElection(
  s: ScopedSession,
  personId: string,
): Promise<InsuranceElection | null> {
  const row = await caseOfPerson(s, personId);
  if (!row) return null;
  const [choice] = await s.tx
    .select()
    .from(onboardingInsurance)
    .where(eq(onboardingInsurance.caseId, row.id));
  if (!choice) return null;
  const family = await s.tx
    .select()
    .from(familyMembers)
    .where(and(eq(familyMembers.orgId, s.actor.orgId), eq(familyMembers.personId, personId)));
  return {
    personId,
    caseId: row.id,
    coverSelf: choice.coverSelf,
    covered: choice.coveredFamilyIds
      .map((id) => family.find((f) => f.id === id))
      .filter((f): f is (typeof family)[number] => Boolean(f))
      .map((f) => ({
        familyMemberId: f.id,
        fullName: f.fullName,
        relation: f.relation,
        dateOfBirth: f.dateOfBirth,
      })),
    nominee: { name: choice.nomineeName, relation: choice.nomineeRelation },
    accepted: (await itemStatus(s, row.id, 'insurance')) === 'accepted',
  };
}
