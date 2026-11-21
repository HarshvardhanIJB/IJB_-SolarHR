import { z } from 'zod';
import { and, asc, eq, isNull } from '@solarhr/db/orm';
import {
  educationRecords,
  emergencyContacts,
  familyMembers,
  onboardingCases,
  people,
  personAddresses,
  personDeclarations,
  personDetails,
  personReferences,
  priorExperiences,
} from '@solarhr/db';
import { desc } from '@solarhr/db/orm';
import {
  removeListRow,
  removeReference,
  saveDeclaration,
  saveListRow,
  saveReference,
  setAddress,
  updateDetails,
  type ListSection,
} from '@solarhr/module-people';
import { ValidationError } from '@solarhr/core';
import type { CaseAccess } from './context';
import { markSaved } from './items';
import { sessionToday } from './context';
import { syncItems } from './cases';
import type { SectionModule } from './section-types';

/*
 * The sections that are plain records of the person: personal details, addresses, emergency
 * contacts, family, education, earlier employment, references and the two declarations. Reading is
 * a direct query by the person's id after the case access was checked; writing goes through the
 * people module's services (so its validation, effective dating and audit rules apply) under the
 * delegated session.
 */

const own = (access: CaseAccess) => access.row.personId;
const orgOf = (access: CaseAccess) => access.s.actor.orgId;

const optional = <T extends z.ZodType>(schema: T) => schema.nullable().optional();

// ------------------------------------------------------------------------------------ personal

export const personalInput = z.strictObject({
  preferredName: optional(z.string().trim().max(80)),
  dateOfBirth: optional(z.string()),
  gender: optional(z.enum(['female', 'male', 'other', 'undisclosed'])),
  maritalStatus: optional(z.enum(['single', 'married', 'divorced', 'widowed', 'undisclosed'])),
  dateOfMarriage: optional(z.string()),
  bloodGroup: optional(z.enum(['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'])),
  nationality: optional(z.string().trim().max(60)),
  personalEmail: optional(z.string().trim().max(200)),
  alternatePhone: optional(z.string().trim().max(20)),
  /** Whether this is the person's first job (the checklist and the earlier-employment step follow). */
  firstJob: z.boolean().nullable().optional(),
});

const personal: SectionModule = {
  async read(access) {
    const [person] = await access.s.tx
      .select({ fullName: people.fullName, phone: people.phone })
      .from(people)
      .where(and(eq(people.orgId, orgOf(access)), eq(people.id, own(access))));
    const [details] = await access.s.tx
      .select()
      .from(personDetails)
      .where(and(eq(personDetails.orgId, orgOf(access)), eq(personDetails.personId, own(access))));
    return {
      fullName: person?.fullName ?? '',
      phone: person?.phone ?? null,
      preferredName: details?.preferredName ?? null,
      dateOfBirth: details?.dateOfBirth ?? null,
      gender: details?.gender ?? null,
      maritalStatus: details?.maritalStatus ?? null,
      dateOfMarriage: details?.dateOfMarriage ?? null,
      bloodGroup: details?.bloodGroup ?? null,
      nationality: details?.nationality ?? null,
      personalEmail: details?.personalEmail ?? null,
      alternatePhone: details?.alternatePhone ?? null,
      firstJob: access.row.firstJob,
    };
  },
  async save(access, raw) {
    const input = personalInput.parse(raw);
    const { firstJob, ...details } = input;
    const married = details.maritalStatus === 'married';
    await updateDetails(access.writer, own(access), {
      ...details,
      dateOfMarriage: married ? (details.dateOfMarriage ?? null) : null,
    });
    if (firstJob !== null && firstJob !== undefined) {
      await access.s.tx
        .update(onboardingCases)
        .set({ firstJob, updatedBy: access.userId })
        .where(eq(onboardingCases.id, access.row.id));
    }
    // The answer decides which documents and sections apply: add the ones that now do.
    const [fresh] = await access.s.tx
      .select()
      .from(onboardingCases)
      .where(eq(onboardingCases.id, access.row.id));
    access.row = fresh!;
    await syncItems(access.writer, fresh!, await sessionToday(access.s));
    await markSaved(access, 'personal');
  },
  async problems(access) {
    const d = (await this.read(access)) as Record<string, unknown>;
    const out: string[] = [];
    if (!d.dateOfBirth) out.push('dateOfBirth');
    if (!d.gender) out.push('gender');
    if (!d.maritalStatus) out.push('maritalStatus');
    if (d.maritalStatus === 'married' && !d.dateOfMarriage) out.push('dateOfMarriage');
    if (!d.nationality) out.push('nationality');
    if (d.firstJob === null || d.firstJob === undefined) out.push('firstJob');
    return out;
  },
};

// ------------------------------------------------------------------------------------ address

const addressPart = z.strictObject({
  line1: z.string().trim().min(1).max(160),
  line2: optional(z.string().trim().max(160)),
  city: z.string().trim().min(1).max(80),
  stateCode: z.string().trim().toUpperCase(),
  pincode: z.string().trim(),
});
export const addressInput = z.strictObject({
  current: addressPart,
  /** The permanent address is the current one. */
  sameAsCurrent: z.boolean(),
  permanent: optional(addressPart),
});

const addressOf = (row: typeof personAddresses.$inferSelect | undefined) =>
  row
    ? {
        line1: row.line1,
        line2: row.line2,
        city: row.city,
        stateCode: row.stateCode,
        pincode: row.pincode,
      }
    : null;

const address: SectionModule = {
  async read(access) {
    const rows = await access.s.tx
      .select()
      .from(personAddresses)
      .where(
        and(
          eq(personAddresses.orgId, orgOf(access)),
          eq(personAddresses.personId, own(access)),
          isNull(personAddresses.effectiveTo),
        ),
      );
    const current = addressOf(rows.find((r) => r.kind === 'current'));
    const permanent = addressOf(rows.find((r) => r.kind === 'permanent'));
    return {
      current,
      permanent,
      sameAsCurrent:
        current !== null &&
        permanent !== null &&
        JSON.stringify(current) === JSON.stringify(permanent),
    };
  },
  async save(access, raw) {
    const input = addressInput.parse(raw);
    const from = await sessionToday(access.s);
    await setAddress(access.writer, own(access), {
      ...input.current,
      kind: 'current',
      effectiveFrom: from,
    });
    const permanent = input.sameAsCurrent ? input.current : input.permanent;
    if (!permanent) throw new ValidationError('errors.onboarding.permanentAddress');
    await setAddress(access.writer, own(access), {
      ...permanent,
      kind: 'permanent',
      effectiveFrom: from,
    });
    await markSaved(access, 'address');
  },
  async problems(access) {
    const d = (await this.read(access)) as { current: unknown; permanent: unknown };
    const out: string[] = [];
    if (!d.current) out.push('currentAddress');
    if (!d.permanent) out.push('permanentAddress');
    return out;
  },
};

// ------------------------------------------------------------------------------------ lists

async function syncList(
  access: CaseAccess,
  section: ListSection,
  existingIds: string[],
  rows: { id?: string | undefined }[],
) {
  const keep = new Set(rows.map((r) => r.id).filter((id): id is string => Boolean(id)));
  for (const id of existingIds) {
    if (!keep.has(id)) await removeListRow(access.writer, own(access), section, id);
  }
  for (const row of rows) await saveListRow(access.writer, own(access), section, row);
}

const idOpt = z.uuid().optional();
const text = (max: number) => z.string().trim().min(1).max(max);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();

export const emergencyInput = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        id: idOpt,
        fullName: text(120),
        relation: text(40),
        phone: z.string().trim(),
        alternatePhone: optText(20),
        priority: z.number().int().min(1).max(5).default(1),
      }),
    )
    .max(5),
});
const emergency: SectionModule = {
  async read(access) {
    const rows = await access.s.tx
      .select()
      .from(emergencyContacts)
      .where(
        and(
          eq(emergencyContacts.orgId, orgOf(access)),
          eq(emergencyContacts.personId, own(access)),
          eq(emergencyContacts.active, true),
        ),
      )
      .orderBy(asc(emergencyContacts.priority), asc(emergencyContacts.createdAt));
    return {
      rows: rows.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        relation: r.relation,
        phone: r.phone,
        alternatePhone: r.alternatePhone,
        priority: r.priority,
      })),
    };
  },
  async save(access, raw) {
    const input = emergencyInput.parse(raw);
    const existing = (await this.read(access)) as { rows: { id: string }[] };
    await syncList(
      access,
      'emergency',
      existing.rows.map((r) => r.id),
      input.rows,
    );
    await markSaved(access, 'emergency');
  },
  async problems(access) {
    const d = (await this.read(access)) as { rows: unknown[] };
    return d.rows.length === 0 ? ['emergencyContact'] : [];
  },
};

export const familyInput = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        id: idOpt,
        relation: text(40),
        fullName: text(120),
        dateOfBirth: optText(10),
        isDependent: z.boolean().default(false),
        occupation: optText(80),
      }),
    )
    .max(20),
});
const family: SectionModule = {
  async read(access) {
    const rows = await access.s.tx
      .select()
      .from(familyMembers)
      .where(
        and(
          eq(familyMembers.orgId, orgOf(access)),
          eq(familyMembers.personId, own(access)),
          eq(familyMembers.active, true),
        ),
      )
      .orderBy(asc(familyMembers.createdAt));
    return {
      rows: rows.map((r) => ({
        id: r.id,
        relation: r.relation,
        fullName: r.fullName,
        dateOfBirth: r.dateOfBirth,
        isDependent: r.isDependent,
        occupation: r.occupation,
      })),
    };
  },
  async save(access, raw) {
    const input = familyInput.parse(raw);
    const existing = (await this.read(access)) as { rows: { id: string }[] };
    await syncList(
      access,
      'family',
      existing.rows.map((r) => r.id),
      input.rows,
    );
    await markSaved(access, 'family');
  },
  // A person with no family to list can still send the step: an empty list is an answer.
  async problems() {
    return [];
  },
};

export const educationInput = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        id: idOpt,
        level: z.enum([
          'secondary',
          'higher_secondary',
          'diploma',
          'graduate',
          'post_graduate',
          'doctorate',
          'other',
        ]),
        qualification: text(120),
        institution: text(160),
        boardOrUniversity: optText(160),
        yearOfPassing: z.number().int().nullable().optional(),
        result: optText(40),
      }),
    )
    .max(12),
});
const education: SectionModule = {
  async read(access) {
    const rows = await access.s.tx
      .select()
      .from(educationRecords)
      .where(
        and(
          eq(educationRecords.orgId, orgOf(access)),
          eq(educationRecords.personId, own(access)),
          eq(educationRecords.active, true),
        ),
      )
      .orderBy(desc(educationRecords.yearOfPassing));
    return {
      rows: rows.map((r) => ({
        id: r.id,
        level: r.level,
        qualification: r.qualification,
        institution: r.institution,
        boardOrUniversity: r.boardOrUniversity,
        yearOfPassing: r.yearOfPassing,
        result: r.result,
      })),
    };
  },
  async save(access, raw) {
    const input = educationInput.parse(raw);
    const existing = (await this.read(access)) as { rows: { id: string }[] };
    await syncList(
      access,
      'education',
      existing.rows.map((r) => r.id),
      input.rows,
    );
    await markSaved(access, 'education');
  },
  async problems(access) {
    const d = (await this.read(access)) as { rows: unknown[] };
    return d.rows.length === 0 ? ['education'] : [];
  },
};

export const experienceInput = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        id: idOpt,
        employer: text(160),
        designation: text(120),
        fromDate: z.string(),
        toDate: optText(10),
        reasonForLeaving: optText(200),
      }),
    )
    .max(12),
});
const experience: SectionModule = {
  async read(access) {
    const rows = await access.s.tx
      .select()
      .from(priorExperiences)
      .where(
        and(
          eq(priorExperiences.orgId, orgOf(access)),
          eq(priorExperiences.personId, own(access)),
          eq(priorExperiences.active, true),
        ),
      )
      .orderBy(desc(priorExperiences.fromDate));
    return {
      rows: rows.map((r) => ({
        id: r.id,
        employer: r.employer,
        designation: r.designation,
        fromDate: r.fromDate,
        toDate: r.toDate,
        reasonForLeaving: r.reasonForLeaving,
      })),
    };
  },
  async save(access, raw) {
    const input = experienceInput.parse(raw);
    const existing = (await this.read(access)) as { rows: { id: string }[] };
    await syncList(
      access,
      'experience',
      existing.rows.map((r) => r.id),
      input.rows,
    );
    await markSaved(access, 'experience');
  },
  async problems(access) {
    const d = (await this.read(access)) as { rows: unknown[] };
    return d.rows.length === 0 ? ['experience'] : [];
  },
};

// ------------------------------------------------------------------------------------ references

export const referencesInput = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        id: idOpt,
        fullName: text(120),
        relationship: text(60),
        organisation: optText(160),
        phone: z.string().trim(),
        email: optText(200),
      }),
    )
    .max(4),
});
const references: SectionModule = {
  async read(access) {
    const rows = await access.s.tx
      .select()
      .from(personReferences)
      .where(
        and(
          eq(personReferences.orgId, orgOf(access)),
          eq(personReferences.personId, own(access)),
          eq(personReferences.active, true),
        ),
      )
      .orderBy(asc(personReferences.createdAt));
    return {
      rows: rows.map((r) => ({
        id: r.id,
        fullName: r.fullName,
        relationship: r.relationship,
        organisation: r.organisation,
        phone: r.phone,
        email: r.email,
      })),
    };
  },
  async save(access, raw) {
    const input = referencesInput.parse(raw);
    const existing = (await this.read(access)) as { rows: { id: string }[] };
    const keep = new Set(input.rows.map((r) => r.id).filter(Boolean));
    for (const row of existing.rows) {
      if (!keep.has(row.id)) await removeReference(access.writer, own(access), row.id);
    }
    for (const row of input.rows) await saveReference(access.writer, own(access), row);
    await markSaved(access, 'references');
  },
  async problems(access) {
    const d = (await this.read(access)) as { rows: unknown[] };
    return d.rows.length < 2 ? ['twoReferences'] : [];
  },
};

// ------------------------------------------------------------------------------------ declarations

export const declarationsInput = z.strictObject({
  health: z.strictObject({ hasItems: z.boolean(), details: optText(1000) }),
  legal: z.strictObject({ hasItems: z.boolean(), details: optText(1000) }),
});

async function latestDeclarations(access: CaseAccess) {
  const rows = await access.s.tx
    .select()
    .from(personDeclarations)
    .where(
      and(
        eq(personDeclarations.orgId, orgOf(access)),
        eq(personDeclarations.personId, own(access)),
      ),
    )
    .orderBy(desc(personDeclarations.declaredOn), desc(personDeclarations.createdAt));
  const pick = (kind: 'health' | 'legal') => {
    const row = rows.find((r) => r.kind === kind);
    return row ? { hasItems: row.hasItems, details: row.details } : null;
  };
  return { health: pick('health'), legal: pick('legal') };
}

const declarations: SectionModule = {
  read: latestDeclarations,
  async save(access, raw) {
    const input = declarationsInput.parse(raw);
    const on = await sessionToday(access.s);
    for (const kind of ['health', 'legal'] as const) {
      await saveDeclaration(access.writer, own(access), {
        kind,
        hasItems: input[kind].hasItems,
        details: input[kind].hasItems ? (input[kind].details ?? null) : null,
        declaredOn: on,
      });
    }
    await markSaved(access, 'declarations');
  },
  async problems(access) {
    const d = await latestDeclarations(access);
    const out: string[] = [];
    if (!d.health) out.push('healthDeclaration');
    if (!d.legal) out.push('legalDeclaration');
    return out;
  },
};

export const basicSections: Record<string, SectionModule> = {
  personal,
  address,
  emergency,
  family,
  education,
  experience,
  references,
  declarations,
};
