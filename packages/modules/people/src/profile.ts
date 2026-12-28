import { and, asc, desc, eq, isNull } from '@solarhr/db/orm';
import type { AnyPgColumn } from '@solarhr/db/pg-core';
import {
  educationRecords,
  emergencyContacts,
  familyMembers,
  nominees,
  people,
  personAddresses,
  personDetails,
  priorExperiences,
} from '@solarhr/db';
import {
  AccessDeniedError,
  NotFoundError,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { maskPhone } from '@solarhr/module-org';
import { PERSON_AUDIT } from './permissions';
import { requireFullPerson, requireVisiblePerson, today, type PersonAccess } from './scope';
import { loadSummaries, reducedSummary, type PersonSummary } from './summary';
import {
  addressInput,
  assertNomineeShares,
  dayBefore,
  detailsInput,
  educationInput,
  emergencyInput,
  experienceInput,
  familyInput,
  nominationInput,
  parseInput,
  type AddressInput,
  type DetailsInput,
  type EducationInput,
  type EmergencyInput,
  type ExperienceInput,
  type FamilyInput,
  type NominationInput,
} from './validation';

/*
 * The profile (PPL-01): personal details, contact, addresses, family, nominees, emergency
 * contacts, education and prior experience. Reading comes in two levels: `full` for HR, payroll
 * and the person themselves, and `basic` (job facts only) for a manager looking at their line.
 * Every edit needs `people.profile.manage` in a scope covering the person and writes an audit row
 * that names the section and the fields changed, never the values (this is personal data).
 */

export type DetailsRow = typeof personDetails.$inferSelect;
export type AddressRow = typeof personAddresses.$inferSelect;
export type FamilyRow = typeof familyMembers.$inferSelect;
export type NomineeRow = typeof nominees.$inferSelect;
export type EmergencyRow = typeof emergencyContacts.$inferSelect;
export type EducationRow = typeof educationRecords.$inferSelect;
export type ExperienceRow = typeof priorExperiences.$inferSelect;

export interface BasicProfile {
  level: 'basic';
  access: PersonAccess;
  summary: PersonSummary;
}

export interface FullProfile {
  level: 'full';
  access: PersonAccess;
  summary: PersonSummary;
  details: DetailsRow | null;
  /** Rows in force today. */
  addresses: AddressRow[];
  /** Earlier addresses, newest first. */
  addressHistory: AddressRow[];
  family: FamilyRow[];
  nominations: Record<'pf' | 'gratuity' | 'insurance', NomineeRow[]>;
  emergencyContacts: EmergencyRow[];
  education: EducationRow[];
  experience: ExperienceRow[];
}

export type Profile = BasicProfile | FullProfile;

/** A person's record at the level the actor is allowed: `full` or the reduced `basic` set. */
export async function readProfile(s: ScopedSession, personId: string): Promise<Profile> {
  const { access } = await requireVisiblePerson(s, personId);
  const contactCondition = access.contact ? { contact: true } : {};
  const [summary] = await loadSummaries(
    s,
    and(eq(people.orgId, s.actor.orgId), eq(people.id, personId))!,
    { ...contactCondition, ids: [personId] },
  );
  if (!summary) throw new NotFoundError();
  if (access.level === 'basic') {
    // The reduced set: no contact data beyond the work email, no terms of employment.
    return { level: 'basic', access, summary: reducedSummary(summary) };
  }
  const orgId = s.actor.orgId;
  const asOf = await today(s.tx, orgId);
  const own = (table: { orgId: AnyPgColumn; personId: AnyPgColumn }) =>
    and(eq(table.orgId, orgId), eq(table.personId, personId));
  const [details] = await s.tx.select().from(personDetails).where(own(personDetails));
  const addressRows = await s.tx
    .select()
    .from(personAddresses)
    .where(own(personAddresses))
    .orderBy(desc(personAddresses.effectiveFrom));
  const inForce = (row: { effectiveFrom: string; effectiveTo: string | null }) =>
    row.effectiveFrom <= asOf && (row.effectiveTo === null || row.effectiveTo >= asOf);
  const family = await s.tx
    .select()
    .from(familyMembers)
    .where(and(own(familyMembers), eq(familyMembers.active, true)))
    .orderBy(asc(familyMembers.createdAt));
  const nomineeRows = await s.tx
    .select()
    .from(nominees)
    .where(and(own(nominees), isNull(nominees.effectiveTo)))
    .orderBy(asc(nominees.createdAt));
  const emergency = await s.tx
    .select()
    .from(emergencyContacts)
    .where(and(own(emergencyContacts), eq(emergencyContacts.active, true)))
    .orderBy(asc(emergencyContacts.priority), asc(emergencyContacts.createdAt));
  const education = await s.tx
    .select()
    .from(educationRecords)
    .where(and(own(educationRecords), eq(educationRecords.active, true)))
    .orderBy(desc(educationRecords.yearOfPassing));
  const experience = await s.tx
    .select()
    .from(priorExperiences)
    .where(and(own(priorExperiences), eq(priorExperiences.active, true)))
    .orderBy(desc(priorExperiences.fromDate));
  const nominations: FullProfile['nominations'] = { pf: [], gratuity: [], insurance: [] };
  for (const row of nomineeRows) nominations[row.nominationType].push(row);
  return {
    level: 'full',
    access,
    summary: { ...summary, phone: access.contact ? summary.phone : maskPhone(summary.phone) },
    details: details ?? null,
    addresses: addressRows.filter(inForce),
    addressHistory: addressRows.filter((row) => !inForce(row)),
    family,
    nominations,
    emergencyContacts: emergency,
    education,
    experience,
  };
}

// ---------------------------------------------------------------------------------------------
// Writes

async function requireManage(s: ScopedSession, personId: string) {
  const found = await requireFullPerson(s, personId);
  if (!found.access.manageProfile) throw new AccessDeniedError();
  return found;
}

async function auditSection(
  s: ScopedSession,
  personId: string,
  action: string,
  metadata: Record<string, unknown>,
) {
  await s.audit({ action, entityType: PERSON_AUDIT, entityId: personId, metadata });
}

function changedKeys(before: Record<string, unknown> | undefined, after: Record<string, unknown>) {
  return Object.keys(after)
    .filter((key) => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after[key] ?? null))
    .sort();
}

/** Personal details and the contact fields of the person row. Partial: absent fields stay. */
export async function updateDetails(s: ScopedSession, personId: string, input: unknown) {
  const { person } = await requireManage(s, personId);
  const data: DetailsInput = parseInput(detailsInput.partial(), input);
  const { workEmail, phone, ...detailFields } = data;
  const [existing] = await s.tx
    .select()
    .from(personDetails)
    .where(and(eq(personDetails.orgId, s.actor.orgId), eq(personDetails.personId, personId)));
  const changed: string[] = [];
  const detailValues = Object.fromEntries(
    Object.entries(detailFields).filter(([, value]) => value !== undefined),
  );
  if (Object.keys(detailValues).length > 0) {
    changed.push(...changedKeys(existing as Record<string, unknown> | undefined, detailValues));
    if (existing) {
      await s.tx
        .update(personDetails)
        .set({ ...detailValues, updatedBy: s.actor.userId })
        .where(eq(personDetails.id, existing.id));
    } else {
      await s.tx.insert(personDetails).values({
        ...detailValues,
        orgId: s.actor.orgId,
        personId,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      });
    }
  }
  const contact: Record<string, string | null> = {};
  if (workEmail !== undefined) contact.workEmail = workEmail;
  if (phone !== undefined) contact.phone = phone;
  if (Object.keys(contact).length > 0) {
    changed.push(...changedKeys(person as Record<string, unknown>, contact));
    await s.tx
      .update(people)
      .set({ ...contact, updatedBy: s.actor.userId })
      .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  }
  if (changed.length > 0) {
    await auditSection(s, personId, 'people.details.update', { fields: changed });
  }
  return { changed };
}

/**
 * Sets an address of one kind from a date. The address in force is closed the day before; an
 * address that starts on the same day is corrected in place.
 */
export async function setAddress(s: ScopedSession, personId: string, input: unknown) {
  await requireManage(s, personId);
  const data: AddressInput = parseInput(addressInput, input);
  const [current] = await s.tx
    .select()
    .from(personAddresses)
    .where(
      and(
        eq(personAddresses.orgId, s.actor.orgId),
        eq(personAddresses.personId, personId),
        eq(personAddresses.kind, data.kind),
        isNull(personAddresses.effectiveTo),
      ),
    );
  if (current && current.effectiveFrom > data.effectiveFrom) {
    throw new ValidationError('errors.people.addressDate');
  }
  const values = {
    line1: data.line1,
    line2: data.line2 ?? null,
    city: data.city,
    stateCode: data.stateCode,
    pincode: data.pincode,
  };
  let row: AddressRow | undefined;
  if (current && current.effectiveFrom === data.effectiveFrom) {
    [row] = await s.tx
      .update(personAddresses)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(eq(personAddresses.id, current.id))
      .returning();
  } else {
    if (current) {
      await s.tx
        .update(personAddresses)
        .set({ effectiveTo: dayBefore(data.effectiveFrom), updatedBy: s.actor.userId })
        .where(eq(personAddresses.id, current.id));
    }
    [row] = await s.tx
      .insert(personAddresses)
      .values({
        ...values,
        orgId: s.actor.orgId,
        personId,
        kind: data.kind,
        effectiveFrom: data.effectiveFrom,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning();
  }
  await auditSection(s, personId, 'people.address.set', {
    kind: data.kind,
    effectiveFrom: data.effectiveFrom,
  });
  return row!;
}

/**
 * Replaces the nominees of one type from a date. Shares are basis points and must total exactly
 * 10 000 (100 %), or the list is empty to withdraw the nomination. The database re-checks the
 * total at commit.
 */
export async function saveNomination(s: ScopedSession, personId: string, input: unknown) {
  await requireManage(s, personId);
  const data: NominationInput = parseInput(nominationInput, input);
  assertNomineeShares(data.nominees);
  const open = await s.tx
    .select()
    .from(nominees)
    .where(
      and(
        eq(nominees.orgId, s.actor.orgId),
        eq(nominees.personId, personId),
        eq(nominees.nominationType, data.nominationType),
        isNull(nominees.effectiveTo),
      ),
    );
  for (const old of open) {
    const closeOn = dayBefore(data.effectiveFrom);
    await s.tx
      .update(nominees)
      .set({
        effectiveTo: closeOn < old.effectiveFrom ? old.effectiveFrom : closeOn,
        updatedBy: s.actor.userId,
      })
      .where(eq(nominees.id, old.id));
  }
  const rows =
    data.nominees.length === 0
      ? []
      : await s.tx
          .insert(nominees)
          .values(
            data.nominees.map((nominee) => ({
              ...nominee,
              dateOfBirth: nominee.dateOfBirth ?? null,
              orgId: s.actor.orgId,
              personId,
              nominationType: data.nominationType,
              effectiveFrom: data.effectiveFrom,
              createdBy: s.actor.userId,
              updatedBy: s.actor.userId,
            })),
          )
          .returning();
  await auditSection(s, personId, 'people.nomination.save', {
    nominationType: data.nominationType,
    nominees: rows.length,
    effectiveFrom: data.effectiveFrom,
  });
  return rows;
}

/** The sections kept as simple lists: one row each, retired with `active = false`. */
const lists = {
  family: { table: familyMembers, schema: familyInput, audit: 'family' },
  emergency: { table: emergencyContacts, schema: emergencyInput, audit: 'emergency' },
  education: { table: educationRecords, schema: educationInput, audit: 'education' },
  experience: { table: priorExperiences, schema: experienceInput, audit: 'experience' },
} as const;
export type ListSection = keyof typeof lists;

/** Adds a row to a list section, or changes the row with `id`. */
export async function saveListRow(
  s: ScopedSession,
  personId: string,
  section: ListSection,
  input: unknown,
): Promise<{ id: string }> {
  await requireManage(s, personId);
  const def = lists[section];
  const data = parseInput(def.schema as never, input) as (
    FamilyInput | EmergencyInput | EducationInput | ExperienceInput
  ) & {
    id?: string;
  };
  const { id, ...values } = data;
  const table = def.table as typeof familyMembers;
  if (id) {
    const updated = await s.tx
      .update(table)
      .set({ ...values, updatedBy: s.actor.userId } as never)
      .where(and(eq(table.orgId, s.actor.orgId), eq(table.personId, personId), eq(table.id, id)))
      .returning({ id: table.id });
    if (updated.length === 0) throw new NotFoundError();
    await auditSection(s, personId, `people.${def.audit}.update`, {
      rowId: id,
      fields: Object.keys(values).sort(),
    });
    return { id };
  }
  const [row] = await s.tx
    .insert(table)
    .values({
      ...values,
      orgId: s.actor.orgId,
      personId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    } as never)
    .returning({ id: table.id });
  await auditSection(s, personId, `people.${def.audit}.add`, { rowId: row!.id });
  return { id: row!.id };
}

/** Retires a row of a list section (it stays in the database, out of the profile). */
export async function removeListRow(
  s: ScopedSession,
  personId: string,
  section: ListSection,
  rowId: string,
): Promise<void> {
  await requireManage(s, personId);
  const table = lists[section].table as typeof familyMembers;
  const updated = await s.tx
    .update(table)
    .set({ active: false, updatedBy: s.actor.userId })
    .where(and(eq(table.orgId, s.actor.orgId), eq(table.personId, personId), eq(table.id, rowId)))
    .returning({ id: table.id });
  if (updated.length === 0) throw new NotFoundError();
  await auditSection(s, personId, `people.${lists[section].audit}.remove`, { rowId });
}
