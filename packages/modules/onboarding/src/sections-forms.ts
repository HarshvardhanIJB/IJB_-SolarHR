import { z } from 'zod';
import { eq } from '@solarhr/db/orm';
import { onboardingItems, type FormKind } from '@solarhr/db';
import { ConflictError, ValidationError } from '@solarhr/core';
import {
  saveIdentityDocument,
  saveListRow,
  saveNomination,
  saveNominationMembers,
  savePfHistory,
} from '@solarhr/module-people';
import { sessionToday, type CaseAccess } from './context';
import { getItem, markSaved } from './items';
import { nominationProblems } from './nominations';
import { familyOptions, formNotes, formSource, formStatus } from './form-state';
import { loadSettings } from './settings';
import type { SectionModule } from './section-types';
import { kitFormFor } from './kit/statutory';

/*
 * The four statutory declarations as sections (ONB-04). Only what the record does not already hold
 * is asked: the relative's name, earlier provident fund membership, nominees and their shares, the
 * family for the pension and for ESI. The identity numbers, address, date of birth and the rest are
 * read from what the person already entered. The generated form and its signature are in
 * `forms-service.ts`; here is the data and what is missing before the form can be made.
 */

const orgOf = (access: CaseAccess) => access.s.actor.orgId;

/** The company's own version of the declaration, where the kit has one, else the product's form. */
async function signedSomewhere(access: CaseAccess, kind: FormKind): Promise<boolean> {
  const company = await kitFormFor(access, kind);
  return company ? company.signed : (await formStatus(access, kind)).signedCurrent;
}
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/*
 * A nominee is a person of the family list the candidate already entered (name, relation and date of birth
 * come from there; only the share, and the guardian of a minor, are asked), or someone else who is added
 * to the family list with it. Nothing about a person is typed twice.
 */
const guardianFields = {
  shareBp: z.number().int().min(1).max(10_000),
  guardianName: optText(120),
  guardianRelation: optText(40),
  guardianAddress: optText(300),
};
const nomineeRow = z.union([
  z.strictObject({ familyId: z.uuid(), ...guardianFields }),
  z.strictObject({
    newMember: z.strictObject({
      fullName: text(120),
      relation: text(40),
      dateOfBirth: isoDate.nullable().optional(),
    }),
    ...guardianFields,
  }),
]);
const memberRow = z.strictObject({
  fullName: text(120),
  relation: text(40),
  dateOfBirth: isoDate.nullable().optional(),
  residingWithMember: z.boolean().nullable().optional(),
  residence: optText(200),
});

export const pfDeclarationInput = z.strictObject({
  relativeName: text(120),
  relativeRelation: z.enum(['father', 'husband']),
  previousMember: z.boolean(),
  previousAccount: optText(40),
  previousEstablishment: optText(160),
  dateOfLeaving: isoDate.nullable().optional(),
  schemeCertificateNo: optText(40),
  pensionWithdrawn: z.boolean().nullable().optional(),
  internationalWorker: z.boolean(),
  country: optText(60),
  passport: z
    .strictObject({ number: z.string().trim().min(5).max(30), expiryDate: isoDate })
    .nullable()
    .optional(),
});
export const pfNominationInput = z.strictObject({
  nominees: z.array(nomineeRow).min(1).max(10),
  pension: z.array(memberRow.omit({ residingWithMember: true, residence: true })).max(12),
});
export const gratuityNominationInput = z.strictObject({
  nominees: z.array(nomineeRow).min(1).max(10),
});
export const esiDeclarationInput = z.strictObject({
  previousEmployer: optText(160),
  members: z.array(memberRow).max(12),
});

/** The nominees as people records: family members by id, and anyone new added to the family list first. */
async function resolveNominees(
  access: CaseAccess,
  rows: z.infer<typeof nomineeRow>[],
): Promise<
  {
    fullName: string;
    relation: string;
    dateOfBirth: string | null;
    shareBp: number;
    guardianName: string | null;
    guardianRelation: string | null;
    guardianAddress: string | null;
  }[]
> {
  const family = await familyOptions(access);
  // Someone new goes onto the family list. When HR has already accepted that list it cannot take new
  // people: say so before anything is written (the nomination must not be half-saved).
  const isNew = (row: (typeof rows)[number]) =>
    'newMember' in row &&
    !family.some(
      (m) =>
        m.fullName.trim().toLowerCase() === row.newMember.fullName.trim().toLowerCase() &&
        m.relation === row.newMember.relation,
    );
  if (rows.some(isNew) && (await getItem(access, 'family')).status === 'accepted')
    throw new ConflictError('errors.onboarding.familyLocked');
  const out = [];
  let addedToFamily = false;
  for (const row of rows) {
    let member: { fullName: string; relation: string; dateOfBirth: string | null };
    if ('familyId' in row) {
      const found = family.find((m) => m.id === row.familyId);
      if (!found) throw new ValidationError('errors.onboarding.badDependant');
      member = found;
    } else {
      const given = row.newMember;
      const same = family.find(
        (m) =>
          m.fullName.trim().toLowerCase() === given.fullName.trim().toLowerCase() &&
          m.relation === given.relation,
      );
      member = same ?? {
        fullName: given.fullName,
        relation: given.relation,
        dateOfBirth: given.dateOfBirth ?? null,
      };
      if (!same) {
        await saveListRow(access.writer, access.row.personId, 'family', {
          relation: given.relation,
          fullName: given.fullName,
          dateOfBirth: given.dateOfBirth ?? null,
          isDependent: false,
        });
        family.push({ id: '', ...member });
        addedToFamily = true;
      }
    }
    out.push({
      fullName: member.fullName,
      relation: member.relation,
      dateOfBirth: member.dateOfBirth,
      shareBp: row.shareBp,
      guardianName: row.guardianName ?? null,
      guardianRelation: row.guardianRelation ?? null,
      guardianAddress: row.guardianAddress ?? null,
    });
  }
  // A family list that changed has to be seen by HR again (an accepted family step cannot take new people).
  if (addedToFamily) await markSaved(access, 'family');
  return out;
}

async function setNotes(access: CaseAccess, key: string, notes: Record<string, string | null>) {
  const item = await getItem(access, key, true);
  await access.s.tx
    .update(onboardingItems)
    .set({ draftMeta: { ...((item.draftMeta ?? {}) as Record<string, unknown>), ...notes } })
    .where(eq(onboardingItems.id, item.id));
}

async function nominationCodes(
  access: CaseAccess,
  nominees: {
    fullName: string;
    relation: string;
    dateOfBirth: string | null;
    shareBp: number;
    guardianName: string | null;
  }[],
): Promise<string[]> {
  const settings = await loadSettings(access.s.tx, orgOf(access));
  const today = await sessionToday(access.s);
  return nominationProblems(nominees, today, settings.minorAgeYears).map((p) => `nomination_${p}`);
}

const pfDeclaration: SectionModule = {
  async read(access) {
    const source = await formSource(access);
    const notes = await formNotes(access);
    return {
      kitForm: (await kitFormFor(access, 'pf_declaration'))?.code ?? null,
      relativeName: notes.relativeName,
      relativeRelation: notes.relativeRelation,
      pf: source.pf
        ? {
            ...source.pf,
            previousAccountLast4: source.pf.previousAccount
              ? source.pf.previousAccount.slice(-4)
              : null,
            previousAccount: null,
          }
        : null,
      passport: source.passport
        ? {
            masked: `••••${source.passport.number.slice(-4)}`,
            expiryDate: source.passport.expiryDate,
          }
        : null,
      uanOnFile: source.uan !== null,
      family: await familyOptions(access),
      form: await formStatus(access, 'pf_declaration'),
    };
  },
  async save(access, raw) {
    const input = pfDeclarationInput.parse(raw);
    const today = await sessionToday(access.s);
    await savePfHistory(access.writer, access.row.personId, {
      previousMember: input.previousMember,
      previousAccount: input.previousMember ? (input.previousAccount ?? null) : null,
      previousEstablishment: input.previousMember ? (input.previousEstablishment ?? null) : null,
      dateOfLeaving: input.previousMember ? (input.dateOfLeaving ?? null) : null,
      schemeCertificateNo: input.previousMember ? (input.schemeCertificateNo ?? null) : null,
      pensionWithdrawn: input.previousMember ? (input.pensionWithdrawn ?? null) : null,
      internationalWorker: input.internationalWorker,
      country: input.country ?? null,
      effectiveFrom: today,
    });
    if (input.internationalWorker && input.passport) {
      await saveIdentityDocument(access.writer, access.row.personId, {
        kind: 'passport',
        number: input.passport.number,
        expiryDate: input.passport.expiryDate,
        effectiveFrom: today,
      });
    }
    await setNotes(access, 'pf_declaration', {
      relativeName: input.relativeName,
      relativeRelation: input.relativeRelation === 'father' ? 'Father' : 'Husband',
    });
    await markSaved(access, 'pf_declaration');
  },
  async problems(access) {
    const source = await formSource(access);
    const notes = await formNotes(access);
    const out: string[] = [];
    if (!notes.relativeName) out.push('relativeName');
    if (!source.pf) out.push('pfAnswers');
    if (source.pf?.previousMember) {
      if (!source.uan) out.push('uan');
      if (!source.pf.previousAccount) out.push('previousAccount');
    }
    if (source.pf?.internationalWorker) {
      if (!source.pf.country) out.push('country');
      if (!source.passport) out.push('passport');
    }
    if (!(await signedSomewhere(access, 'pf_declaration'))) out.push('formNotSigned');
    return out;
  },
};

const pfNomination: SectionModule = {
  async read(access) {
    const source = await formSource(access);
    return {
      kitForm: (await kitFormFor(access, 'pf_nomination'))?.code ?? null,
      nominees: source.pfNominees,
      pension: source.pensionMembers,
      minorAgeYears: (await loadSettings(access.s.tx, orgOf(access))).minorAgeYears,
      family: await familyOptions(access),
      form: await formStatus(access, 'pf_nomination'),
    };
  },
  async save(access, raw) {
    const input = pfNominationInput.parse(raw);
    const today = await sessionToday(access.s);
    const nominees = await resolveNominees(access, input.nominees);
    const codes = await nominationCodes(access, nominees);
    if (codes.length > 0) throw new ValidationError(`errors.onboarding.${codes[0]}`);
    await saveNomination(access.writer, access.row.personId, {
      nominationType: 'pf',
      nominees,
      effectiveFrom: today,
    });
    await saveNominationMembers(access.writer, access.row.personId, {
      kind: 'pension',
      members: input.pension,
      effectiveFrom: today,
    });
    await markSaved(access, 'pf_nomination');
  },
  async problems(access) {
    const source = await formSource(access);
    const out = await nominationCodes(access, source.pfNominees);
    if (!(await signedSomewhere(access, 'pf_nomination'))) out.push('formNotSigned');
    return out;
  },
};

const gratuityNomination: SectionModule = {
  async read(access) {
    const source = await formSource(access);
    return {
      kitForm: (await kitFormFor(access, 'gratuity_nomination'))?.code ?? null,
      nominees: source.gratuityNominees,
      minorAgeYears: (await loadSettings(access.s.tx, orgOf(access))).minorAgeYears,
      family: await familyOptions(access),
      form: await formStatus(access, 'gratuity_nomination'),
    };
  },
  async save(access, raw) {
    const input = gratuityNominationInput.parse(raw);
    const today = await sessionToday(access.s);
    const nominees = await resolveNominees(access, input.nominees);
    const codes = await nominationCodes(access, nominees);
    if (codes.length > 0) throw new ValidationError(`errors.onboarding.${codes[0]}`);
    await saveNomination(access.writer, access.row.personId, {
      nominationType: 'gratuity',
      nominees,
      effectiveFrom: today,
    });
    await markSaved(access, 'gratuity_nomination');
  },
  async problems(access) {
    const source = await formSource(access);
    const out = await nominationCodes(access, source.gratuityNominees);
    if (!(await signedSomewhere(access, 'gratuity_nomination'))) out.push('formNotSigned');
    return out;
  },
};

const esiDeclaration: SectionModule = {
  async read(access) {
    const source = await formSource(access);
    return {
      kitForm: (await kitFormFor(access, 'esi_declaration'))?.code ?? null,
      previousEmployer: source.previousEmployer,
      members: source.esiMembers,
      esicOnFile: source.esicNumber !== null,
      family: await familyOptions(access),
      form: await formStatus(access, 'esi_declaration'),
    };
  },
  async save(access, raw) {
    const input = esiDeclarationInput.parse(raw);
    const today = await sessionToday(access.s);
    await saveNominationMembers(access.writer, access.row.personId, {
      kind: 'esi',
      members: input.members,
      effectiveFrom: today,
    });
    await setNotes(access, 'esi_declaration', { previousEmployer: input.previousEmployer ?? null });
    await markSaved(access, 'esi_declaration');
  },
  async problems(access) {
    const out: string[] = [];
    // An empty family is an answer; the form is signed all the same.
    if (!(await signedSomewhere(access, 'esi_declaration'))) out.push('formNotSigned');
    return out;
  },
};

export const formSections: Record<FormKind, SectionModule> = {
  pf_declaration: pfDeclaration,
  pf_nomination: pfNomination,
  gratuity_nomination: gratuityNomination,
  esi_declaration: esiDeclaration,
};

/** Problems with the data alone (before the form can be made), without the signature. */
export async function dataProblems(access: CaseAccess, kind: FormKind): Promise<string[]> {
  return (await formSections[kind].problems(access)).filter((p) => p !== 'formNotSigned');
}
