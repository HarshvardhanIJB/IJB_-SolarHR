import { z } from 'zod';
import { and, asc, eq } from '@solarhr/db/orm';
import {
  familyMembers,
  onboardingConsents,
  onboardingInsurance,
  onboardingTax,
  onboardingWordings,
} from '@solarhr/db';
import { getFieldCipher, ValidationError, type ScopedSession } from '@solarhr/core';
import { loadRuleBook } from '@solarhr/module-rules';
import { TAX_HEADS_PURPOSE, TAX_PREVIOUS_PURPOSE, type WordingKind } from './permissions';
import { sessionToday, trustedSession, type CaseAccess } from './context';
import { markSaved } from './items';
import { ageOn } from './nominations';
import { coverProblems, memberEligibility, type CoverMember } from './insurance';
import { insuranceRulesAsOf, taxHeadsAsOf, wordingAsOf } from './settings';
import type { SectionModule } from './section-types';

const orgOf = (access: CaseAccess) => access.s.actor.orgId;

// -------------------------------------------------------------------------------------- consents

const CONSENT_KINDS = [
  'background_verification',
  'data_protection',
] as const satisfies readonly WordingKind[];

export const consentsInput = z.strictObject({
  accept: z.array(z.enum(CONSENT_KINDS)).max(2),
});

export interface ConsentView {
  kind: (typeof CONSENT_KINDS)[number];
  /** The wording that was agreed to (read again at any time), or the one in force when not agreed yet. */
  wording: { id: string; version: string; title: string; body: string };
  accepted: { at: string; via: string } | null;
}

async function consentViews(access: CaseAccess): Promise<ConsentView[]> {
  const today = await sessionToday(access.s);
  const given = await access.s.tx
    .select({ consent: onboardingConsents, wording: onboardingWordings })
    .from(onboardingConsents)
    .innerJoin(onboardingWordings, eq(onboardingWordings.id, onboardingConsents.wordingId))
    .where(eq(onboardingConsents.caseId, access.row.id));
  const out: ConsentView[] = [];
  for (const kind of CONSENT_KINDS) {
    const row = given.find((g) => g.consent.kind === kind);
    const wording = row?.wording ?? (await wordingAsOf(access.s.tx, orgOf(access), kind, today));
    out.push({
      kind,
      wording: {
        id: wording.id,
        version: wording.version,
        title: wording.title,
        body: wording.body,
      },
      accepted: row ? { at: row.consent.acceptedAt.toISOString(), via: row.consent.via } : null,
    });
  }
  return out;
}

const consents: SectionModule = {
  async read(access) {
    return { consents: await consentViews(access) };
  },
  async save(access, raw) {
    const input = consentsInput.parse(raw);
    const today = await sessionToday(access.s);
    for (const kind of input.accept) {
      const wording = await wordingAsOf(access.s.tx, orgOf(access), kind, today);
      await access.s.tx
        .insert(onboardingConsents)
        .values({
          orgId: orgOf(access),
          caseId: access.row.id,
          kind,
          wordingId: wording.id,
          recordedBy: access.userId,
          via: access.via,
        })
        .onConflictDoNothing();
    }
    await markSaved(access, 'consents');
  },
  async problems(access) {
    return (await consentViews(access)).filter((c) => !c.accepted).map((c) => `consent_${c.kind}`);
  },
};

// ----------------------------------------------------------------------------------------- tax

/** The country the rule packs are scoped to (the product serves one). */
const COUNTRY = 'IN';

/** A tax year as the income-tax pack defines it (first day, last day, label such as 2026-27). */
export interface TaxYear {
  start: string;
  end: string;
  label: string;
}

/** The income-tax pack's tax year in force on a date; null when no income-tax rule is in force then. */
export async function taxYearAt(s: ScopedSession, date: string): Promise<TaxYear | null> {
  const book = await loadRuleBook(trustedSession(s));
  try {
    const r = book.resolve('income_tax', { date, scope: { country: COUNTRY } });
    return {
      start: r.date('tax_year_start'),
      end: r.date('tax_year_end'),
      label: r.text('tax_year'),
    };
  } catch {
    return null;
  }
}

/** The regimes the income tax pack offers on a date, and its default; null when no rule is in force. */
export async function taxRegimesAt(
  s: ScopedSession,
  date: string,
): Promise<{ options: string[]; defaultRegime: string } | null> {
  const book = await loadRuleBook(trustedSession(s));
  try {
    const resolution = book.resolve('income_tax', { date, scope: { country: COUNTRY } });
    const field = book.pack('income_tax').fields.find((f) => f.name === 'default_regime') as
      { options?: readonly string[] } | undefined;
    const options = [...(field?.options ?? [])];
    if (options.length === 0) return null;
    return { options, defaultRegime: resolution.text('default_regime') };
  } catch {
    return null;
  }
}

const paise = z.string().regex(/^\d{1,13}$/, 'errors.onboarding.badAmount');

export const taxInput = z.strictObject({
  regime: z.string().trim().min(2).max(20),
  /** Declared amount per head, in paise; a head left out is nothing declared. */
  heads: z.record(z.string(), paise.nullable()).default({}),
  hasPreviousEmployer: z.boolean().nullable().optional(),
  previous: z
    .strictObject({
      employerName: z.string().trim().max(160).nullable().optional(),
      income: paise,
      taxDeducted: paise,
    })
    .nullable()
    .optional(),
});

async function openJson<T>(
  access: CaseAccess,
  enc: string | null,
  purpose: string,
): Promise<T | null> {
  if (!enc) return null;
  return JSON.parse(await getFieldCipher().decrypt(enc, { orgId: orgOf(access), purpose })) as T;
}

export interface TaxView {
  asOf: string;
  regimes: string[];
  defaultRegime: string | null;
  regime: string | null;
  heads: {
    key: string;
    label: string;
    hint: string;
    regimes: string[];
    /** Paise as text for the person themselves; null when none is declared or the viewer may not see it. */
    paise: string | null;
    declared: boolean;
  }[];
  joinsMidYear: boolean;
  hasPreviousEmployer: boolean | null;
  previous: {
    employerName: string | null;
    income: string | null;
    taxDeducted: string | null;
    declared: boolean;
  } | null;
  /** The amounts are shown to the person themselves only: HR sees that they are there, masked. */
  amountsVisible: boolean;
}

async function taxView(access: CaseAccess, withAmounts = false): Promise<TaxView> {
  const today = await sessionToday(access.s);
  const [row] = await access.s.tx
    .select()
    .from(onboardingTax)
    .where(eq(onboardingTax.caseId, access.row.id));
  const rules =
    (await taxRegimesAt(access.s, today)) ?? (await taxRegimesAt(access.s, access.row.joiningDate));
  // The amounts go to the candidate themselves, and only through `readTaxAmounts` (a call that carries no amount in a URL).
  const visible = withAmounts && access.via === 'candidate';
  const declaredHeads =
    (await openJson<Record<string, string>>(access, row?.headsEnc ?? null, TAX_HEADS_PURPOSE)) ??
    {};
  const previous = await openJson<{ income: string; taxDeducted: string }>(
    access,
    row?.previousEnc ?? null,
    TAX_PREVIOUS_PURPOSE,
  );
  const heads = await taxHeadsAsOf(access.s.tx, orgOf(access), today);
  return {
    asOf: today,
    regimes: rules?.options ?? [],
    defaultRegime: rules?.defaultRegime ?? null,
    regime: row?.regime ?? null,
    heads: heads.map((h) => ({
      key: h.key,
      label: h.label,
      hint: h.hint,
      regimes: h.regimes,
      paise: visible ? (declaredHeads[h.key] ?? null) : null,
      declared: declaredHeads[h.key] !== undefined,
    })),
    joinsMidYear: (access.row.facts as { joinsMidYear?: boolean }).joinsMidYear === true,
    hasPreviousEmployer: row?.hasPreviousEmployer ?? null,
    previous: row?.hasPreviousEmployer
      ? {
          employerName: row.previousEmployerName,
          income: visible ? (previous?.income ?? null) : null,
          taxDeducted: visible ? (previous?.taxDeducted ?? null) : null,
          declared: previous !== null,
        }
      : null,
    amountsVisible: visible,
  };
}

/** The tax section with the amounts the candidate declared, for the candidate's own form. */
export function readTaxAmounts(access: CaseAccess): Promise<TaxView> {
  return taxView(access, true);
}

const tax: SectionModule = {
  read: (access) => taxView(access, false),
  async save(access, raw) {
    const input = taxInput.parse(raw);
    const today = await sessionToday(access.s);
    const rules =
      (await taxRegimesAt(access.s, today)) ??
      (await taxRegimesAt(access.s, access.row.joiningDate));
    if (!rules) throw new ValidationError('errors.onboarding.noTaxRules');
    if (!rules.options.includes(input.regime))
      throw new ValidationError('errors.onboarding.badRegime');
    const heads = await taxHeadsAsOf(access.s.tx, orgOf(access), today);
    const known = new Map(heads.map((h) => [h.key, h]));
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(input.heads)) {
      if (value === null || value === '0') continue;
      const head = known.get(key);
      if (!head) throw new ValidationError('errors.onboarding.badHead');
      // A head the chosen regime does not allow cannot be claimed under it.
      if (!head.regimes.includes(input.regime))
        throw new ValidationError('errors.onboarding.headNotInRegime');
      clean[key] = value;
    }
    const midYear = (access.row.facts as { joinsMidYear?: boolean }).joinsMidYear === true;
    const previous = midYear && input.hasPreviousEmployer ? input.previous : null;
    if (midYear && input.hasPreviousEmployer && !previous)
      throw new ValidationError('errors.onboarding.previousIncome');
    const cipher = getFieldCipher();
    const values = {
      regime: input.regime,
      regimeAsOf: today,
      headsEnc: await cipher.encrypt(JSON.stringify(clean), {
        orgId: orgOf(access),
        purpose: TAX_HEADS_PURPOSE,
      }),
      hasPreviousEmployer: midYear ? (input.hasPreviousEmployer ?? null) : null,
      previousEmployerName: previous?.employerName ?? null,
      previousEnc: previous
        ? await cipher.encrypt(
            JSON.stringify({ income: previous.income, taxDeducted: previous.taxDeducted }),
            { orgId: orgOf(access), purpose: TAX_PREVIOUS_PURPOSE },
          )
        : null,
      updatedBy: access.userId,
    };
    const [existing] = await access.s.tx
      .select({ id: onboardingTax.id })
      .from(onboardingTax)
      .where(eq(onboardingTax.caseId, access.row.id));
    if (existing)
      await access.s.tx.update(onboardingTax).set(values).where(eq(onboardingTax.id, existing.id));
    else
      await access.s.tx.insert(onboardingTax).values({
        ...values,
        orgId: orgOf(access),
        caseId: access.row.id,
        createdBy: access.userId,
      });
    await markSaved(access, 'tax');
  },
  async problems(access) {
    const view = await taxView(access);
    const out: string[] = [];
    if (!view.regime) out.push('regime');
    if (view.joinsMidYear) {
      if (view.hasPreviousEmployer === null) out.push('previousEmployerAnswer');
      else if (view.hasPreviousEmployer && !view.previous?.declared) out.push('previousIncome');
    }
    return out;
  },
};

// ------------------------------------------------------------------------------------- insurance

export const insuranceInput = z.strictObject({
  coverSelf: z.boolean(),
  coveredFamilyIds: z.array(z.uuid()).max(20),
  nomineeFamilyId: z.uuid().nullable().optional(),
  nomineeName: z.string().trim().max(120).nullable().optional(),
  nomineeRelation: z.string().trim().max(40).nullable().optional(),
});

async function familyOf(access: CaseAccess): Promise<CoverMember[]> {
  const rows = await access.s.tx
    .select()
    .from(familyMembers)
    .where(
      and(
        eq(familyMembers.orgId, orgOf(access)),
        eq(familyMembers.personId, access.row.personId),
        eq(familyMembers.active, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt));
  return rows.map((r) => ({
    id: r.id,
    relation: r.relation,
    fullName: r.fullName,
    dateOfBirth: r.dateOfBirth,
  }));
}

export interface InsuranceView {
  members: (CoverMember & { eligible: boolean; reason: string | null; age: number | null })[];
  coverSelf: boolean;
  coveredFamilyIds: string[];
  nominee: { familyId: string | null; name: string | null; relation: string | null };
}

async function insuranceView(access: CaseAccess): Promise<InsuranceView> {
  const today = await sessionToday(access.s);
  const rules = await insuranceRulesAsOf(access.s.tx, orgOf(access), today);
  const family = await familyOf(access);
  const [row] = await access.s.tx
    .select()
    .from(onboardingInsurance)
    .where(eq(onboardingInsurance.caseId, access.row.id));
  return {
    members: family.map((m) => {
      const verdict = memberEligibility(m, rules, today);
      return {
        ...m,
        eligible: verdict.eligible,
        reason: verdict.reason,
        age: m.dateOfBirth ? ageOn(m.dateOfBirth, today) : null,
      };
    }),
    coverSelf: row?.coverSelf ?? true,
    coveredFamilyIds: row?.coveredFamilyIds ?? [],
    nominee: {
      familyId: row?.nomineeFamilyId ?? null,
      name: row?.nomineeName ?? null,
      relation: row?.nomineeRelation ?? null,
    },
  };
}

const insurance: SectionModule = {
  read: insuranceView,
  async save(access, raw) {
    const input = insuranceInput.parse(raw);
    const today = await sessionToday(access.s);
    const rules = await insuranceRulesAsOf(access.s.tx, orgOf(access), today);
    const family = await familyOf(access);
    const byId = new Map(family.map((m) => [m.id, m]));
    const selected = input.coveredFamilyIds.map((id) => {
      const member = byId.get(id);
      if (!member) throw new ValidationError('errors.onboarding.badDependant');
      return member;
    });
    if (coverProblems(selected, rules, today).length > 0)
      throw new ValidationError('errors.onboarding.coverNotAllowed');
    let nomineeName = input.nomineeName ?? null;
    let nomineeRelation = input.nomineeRelation ?? null;
    if (input.nomineeFamilyId) {
      const member = byId.get(input.nomineeFamilyId);
      if (!member) throw new ValidationError('errors.onboarding.badDependant');
      nomineeName = member.fullName;
      nomineeRelation = member.relation;
    }
    const values = {
      coverSelf: input.coverSelf,
      coveredFamilyIds: input.coveredFamilyIds,
      nomineeFamilyId: input.nomineeFamilyId ?? null,
      nomineeName,
      nomineeRelation,
      updatedBy: access.userId,
    };
    const [existing] = await access.s.tx
      .select({ id: onboardingInsurance.id })
      .from(onboardingInsurance)
      .where(eq(onboardingInsurance.caseId, access.row.id));
    if (existing)
      await access.s.tx
        .update(onboardingInsurance)
        .set(values)
        .where(eq(onboardingInsurance.id, existing.id));
    else
      await access.s.tx.insert(onboardingInsurance).values({
        ...values,
        orgId: orgOf(access),
        caseId: access.row.id,
        createdBy: access.userId,
      });
    await markSaved(access, 'insurance');
  },
  async problems(access) {
    const view = await insuranceView(access);
    const out: string[] = [];
    if (!view.nominee.name) out.push('insuranceNominee');
    return out;
  },
};

export const miscSections: Record<string, SectionModule> = { consents, tax, insurance };

// ---------------------------------------------------------------------------- for the tax package

export interface JoiningTaxDeclaration {
  personId: string;
  caseId: string;
  /** The day the person joined (the onboarding case's joining date). */
  joiningDate: string;
  /**
   * The tax year the declaration is for: the income-tax pack's year in force on the joining date. Its
   * earlier employer's pay, its declared heads and its regime belong to that year only. Null when no
   * income-tax rule is in force on the joining date.
   */
  taxYear: TaxYear | null;
  regime: string | null;
  regimeAsOf: string | null;
  /** Declared amount per head, paise. */
  heads: Record<string, bigint>;
  joinsMidYear: boolean;
  previousEmployer: { name: string | null; incomePaise: bigint; taxDeductedPaise: bigint } | null;
  /** HR has accepted the declaration. */
  accepted: boolean;
}
