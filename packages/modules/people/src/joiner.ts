import { and, asc, desc, eq, isNull } from '@solarhr/db/orm';
import {
  people,
  personDeclarations,
  personIdentityDocuments,
  personNominationMembers,
  personPfHistory,
  personPreJoining,
  personReferences,
} from '@solarhr/db';
import {
  AccessDeniedError,
  getFieldCipher,
  NotFoundError,
  type ScopedSession,
} from '@solarhr/core';
import { PERSON_AUDIT } from './permissions';
import { requireFullPerson } from './scope';
import {
  dayBefore,
  declarationInput,
  identityDocumentInput,
  nominationMembersInput,
  parseInput,
  pfHistoryInput,
  referenceInput,
} from './validation';

/*
 * What a joiner gives that the record of a serving employee did not carry (WP-17): passport and
 * driving licence, earlier provident fund membership, the family listed for pension and ESI,
 * references and two declarations. Same rules as the rest of the module: editing needs
 * `people.profile.manage` in a scope covering the person, changes to values over time are
 * effective-dated rows, numbers are sealed and shown by their last four characters, and the audit
 * row names the section and the kind, never a value. Reading by the person's own session or by HR
 * follows the profile's access rule; the onboarding module reads these tables itself after its own
 * case access check, and writes through these functions.
 */

const IDENTITY_PURPOSE = 'person_identity_documents.number';
const PF_PURPOSE = 'person_pf_history.account';

async function requireManage(s: ScopedSession, personId: string) {
  const found = await requireFullPerson(s, personId);
  if (!found.access.manageProfile) throw new AccessDeniedError();
  return found;
}

const audit = (
  s: ScopedSession,
  personId: string,
  action: string,
  metadata: Record<string, unknown>,
) => s.audit({ action, entityType: PERSON_AUDIT, entityId: personId, metadata });

const last4 = (value: string) => value.replace(/[^A-Za-z0-9]/g, '').slice(-4);

// ------------------------------------------------------------------------------ identity documents

export interface IdentityDocumentView {
  id: string;
  kind: 'passport' | 'driving_licence';
  /** Last four characters only. */
  last4: string;
  expiryDate: string | null;
  issuingCountry: string | null;
}

/** Passport or driving licence from a date. The one in force is closed the day before. */
export async function saveIdentityDocument(s: ScopedSession, personId: string, input: unknown) {
  await requireManage(s, personId);
  const data = parseInput(identityDocumentInput, input);
  const orgId = s.actor.orgId;
  const [current] = await s.tx
    .select()
    .from(personIdentityDocuments)
    .where(
      and(
        eq(personIdentityDocuments.orgId, orgId),
        eq(personIdentityDocuments.personId, personId),
        eq(personIdentityDocuments.kind, data.kind),
        isNull(personIdentityDocuments.effectiveTo),
      ),
    );
  const values = {
    numberEnc: await getFieldCipher().encrypt(data.number, { orgId, purpose: IDENTITY_PURPOSE }),
    numberLast4: last4(data.number),
    expiryDate: data.expiryDate ?? null,
    issuingCountry: data.issuingCountry ?? null,
  };
  let id: string;
  if (current && current.effectiveFrom >= data.effectiveFrom) {
    // A correction on the same day (or an earlier one): change the row in force.
    await s.tx
      .update(personIdentityDocuments)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(eq(personIdentityDocuments.id, current.id));
    id = current.id;
  } else {
    if (current) {
      await s.tx
        .update(personIdentityDocuments)
        .set({ effectiveTo: dayBefore(data.effectiveFrom), updatedBy: s.actor.userId })
        .where(eq(personIdentityDocuments.id, current.id));
    }
    const [row] = await s.tx
      .insert(personIdentityDocuments)
      .values({
        ...values,
        orgId,
        personId,
        kind: data.kind,
        effectiveFrom: data.effectiveFrom,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning({ id: personIdentityDocuments.id });
    id = row!.id;
  }
  await audit(s, personId, 'people.identity_document.save', {
    kind: data.kind,
    recordId: id,
    effectiveFrom: data.effectiveFrom,
  });
  return { id };
}

/** The number of a passport or licence, for the document it is printed on (decrypted on the server). */
export async function openIdentityDocumentNumber(
  s: ScopedSession,
  personId: string,
  kind: 'passport' | 'driving_licence',
): Promise<string | null> {
  await requireFullPerson(s, personId);
  const [row] = await s.tx
    .select({ enc: personIdentityDocuments.numberEnc })
    .from(personIdentityDocuments)
    .where(
      and(
        eq(personIdentityDocuments.orgId, s.actor.orgId),
        eq(personIdentityDocuments.personId, personId),
        eq(personIdentityDocuments.kind, kind),
        isNull(personIdentityDocuments.effectiveTo),
      ),
    );
  if (!row) return null;
  return getFieldCipher().decrypt(row.enc, {
    orgId: s.actor.orgId,
    purpose: IDENTITY_PURPOSE,
  });
}

// ------------------------------------------------------------------------------ earlier PF

export interface PfHistoryView {
  previousMember: boolean;
  previousAccountLast4: string | null;
  previousEstablishment: string | null;
  dateOfLeaving: string | null;
  schemeCertificateNo: string | null;
  pensionWithdrawn: boolean | null;
  internationalWorker: boolean;
  country: string | null;
  effectiveFrom: string;
}

/** Earlier provident fund membership and the international-worker flag, from a date. */
export async function savePfHistory(s: ScopedSession, personId: string, input: unknown) {
  await requireManage(s, personId);
  const data = parseInput(pfHistoryInput, input);
  const orgId = s.actor.orgId;
  const values = {
    previousMember: data.previousMember,
    previousAccountEnc: data.previousAccount
      ? await getFieldCipher().encrypt(data.previousAccount, { orgId, purpose: PF_PURPOSE })
      : null,
    previousAccountLast4: data.previousAccount ? last4(data.previousAccount) : null,
    previousEstablishment: data.previousEstablishment ?? null,
    dateOfLeaving: data.dateOfLeaving ?? null,
    schemeCertificateNo: data.schemeCertificateNo ?? null,
    pensionWithdrawn: data.pensionWithdrawn ?? null,
    internationalWorker: data.internationalWorker,
    country: data.internationalWorker ? (data.country ?? null) : null,
  };
  const [current] = await s.tx
    .select()
    .from(personPfHistory)
    .where(
      and(
        eq(personPfHistory.orgId, orgId),
        eq(personPfHistory.personId, personId),
        isNull(personPfHistory.effectiveTo),
      ),
    );
  let id: string;
  if (current && current.effectiveFrom >= data.effectiveFrom) {
    await s.tx
      .update(personPfHistory)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(eq(personPfHistory.id, current.id));
    id = current.id;
  } else {
    if (current) {
      await s.tx
        .update(personPfHistory)
        .set({ effectiveTo: dayBefore(data.effectiveFrom), updatedBy: s.actor.userId })
        .where(eq(personPfHistory.id, current.id));
    }
    const [row] = await s.tx
      .insert(personPfHistory)
      .values({
        ...values,
        orgId,
        personId,
        effectiveFrom: data.effectiveFrom,
        createdBy: s.actor.userId,
        updatedBy: s.actor.userId,
      })
      .returning({ id: personPfHistory.id });
    id = row!.id;
  }
  await audit(s, personId, 'people.pf_history.save', { recordId: id });
  return { id };
}

// ------------------------------------------------------------------------------ pension and ESI lists

/** Replaces the family listed for the pension or for the ESI declaration, from a date. */
export async function saveNominationMembers(s: ScopedSession, personId: string, input: unknown) {
  await requireManage(s, personId);
  const data = parseInput(nominationMembersInput, input);
  const orgId = s.actor.orgId;
  const open = await s.tx
    .select()
    .from(personNominationMembers)
    .where(
      and(
        eq(personNominationMembers.orgId, orgId),
        eq(personNominationMembers.personId, personId),
        eq(personNominationMembers.kind, data.kind),
        isNull(personNominationMembers.effectiveTo),
      ),
    );
  for (const old of open) {
    const closeOn = dayBefore(data.effectiveFrom);
    await s.tx
      .update(personNominationMembers)
      .set({
        effectiveTo: closeOn < old.effectiveFrom ? old.effectiveFrom : closeOn,
        updatedBy: s.actor.userId,
      })
      .where(eq(personNominationMembers.id, old.id));
  }
  const rows =
    data.members.length === 0
      ? []
      : await s.tx
          .insert(personNominationMembers)
          .values(
            data.members.map((member) => ({
              ...member,
              dateOfBirth: member.dateOfBirth ?? null,
              residingWithMember: member.residingWithMember ?? null,
              residence: member.residence ?? null,
              orgId,
              personId,
              kind: data.kind,
              effectiveFrom: data.effectiveFrom,
              createdBy: s.actor.userId,
              updatedBy: s.actor.userId,
            })),
          )
          .returning();
  await audit(s, personId, 'people.nomination_members.save', {
    kind: data.kind,
    members: rows.length,
    effectiveFrom: data.effectiveFrom,
  });
  return rows;
}

// ------------------------------------------------------------------------------ references

/** Adds a reference, or changes the one with `id`. */
export async function saveReference(
  s: ScopedSession,
  personId: string,
  input: unknown,
): Promise<{ id: string }> {
  await requireManage(s, personId);
  const { id, ...values } = parseInput(referenceInput, input);
  const orgId = s.actor.orgId;
  if (id) {
    const updated = await s.tx
      .update(personReferences)
      .set({ ...values, updatedBy: s.actor.userId })
      .where(
        and(
          eq(personReferences.orgId, orgId),
          eq(personReferences.personId, personId),
          eq(personReferences.id, id),
        ),
      )
      .returning({ id: personReferences.id });
    if (updated.length === 0) throw new NotFoundError();
    await audit(s, personId, 'people.reference.update', { rowId: id });
    return { id };
  }
  const [row] = await s.tx
    .insert(personReferences)
    .values({
      ...values,
      email: values.email ?? null,
      organisation: values.organisation ?? null,
      orgId,
      personId,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: personReferences.id });
  await audit(s, personId, 'people.reference.add', { rowId: row!.id });
  return { id: row!.id };
}

/** Retires a reference (it stays in the database, out of the record). */
export async function removeReference(s: ScopedSession, personId: string, rowId: string) {
  await requireManage(s, personId);
  const updated = await s.tx
    .update(personReferences)
    .set({ active: false, updatedBy: s.actor.userId })
    .where(
      and(
        eq(personReferences.orgId, s.actor.orgId),
        eq(personReferences.personId, personId),
        eq(personReferences.id, rowId),
      ),
    )
    .returning({ id: personReferences.id });
  if (updated.length === 0) throw new NotFoundError();
  await audit(s, personId, 'people.reference.remove', { rowId });
}

// ------------------------------------------------------------------------------ declarations

/** Declares health conditions or pending legal proceedings. A new declaration becomes the one in force. */
export async function saveDeclaration(s: ScopedSession, personId: string, input: unknown) {
  await requireManage(s, personId);
  const data = parseInput(declarationInput, input);
  const [row] = await s.tx
    .insert(personDeclarations)
    .values({
      orgId: s.actor.orgId,
      personId,
      kind: data.kind,
      hasItems: data.hasItems,
      details: data.hasItems ? (data.details ?? null) : null,
      declaredOn: data.declaredOn,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning({ id: personDeclarations.id });
  // Neither the answer nor the details go to the audit log.
  await audit(s, personId, 'people.declaration.save', { kind: data.kind, recordId: row!.id });
  return { id: row!.id };
}

// ------------------------------------------------------------------------------ reading

export interface JoinerData {
  identityDocuments: IdentityDocumentView[];
  pfHistory: PfHistoryView | null;
  pensionMembers: (typeof personNominationMembers.$inferSelect)[];
  esiMembers: (typeof personNominationMembers.$inferSelect)[];
  references: (typeof personReferences.$inferSelect)[];
  declarations: Record<
    'health' | 'legal',
    { hasItems: boolean; details: string | null; declaredOn: string } | null
  >;
}

/**
 * The joiner sections of a person's record as the person (or HR) sees them: numbers by their last
 * four characters. Needs the full profile level.
 */
export async function readJoinerData(s: ScopedSession, personId: string): Promise<JoinerData> {
  await requireFullPerson(s, personId);
  const orgId = s.actor.orgId;
  const docs = await s.tx
    .select()
    .from(personIdentityDocuments)
    .where(
      and(
        eq(personIdentityDocuments.orgId, orgId),
        eq(personIdentityDocuments.personId, personId),
        isNull(personIdentityDocuments.effectiveTo),
      ),
    );
  const [pf] = await s.tx
    .select()
    .from(personPfHistory)
    .where(
      and(
        eq(personPfHistory.orgId, orgId),
        eq(personPfHistory.personId, personId),
        isNull(personPfHistory.effectiveTo),
      ),
    );
  const members = await s.tx
    .select()
    .from(personNominationMembers)
    .where(
      and(
        eq(personNominationMembers.orgId, orgId),
        eq(personNominationMembers.personId, personId),
        isNull(personNominationMembers.effectiveTo),
      ),
    )
    .orderBy(asc(personNominationMembers.createdAt));
  const references = await s.tx
    .select()
    .from(personReferences)
    .where(
      and(
        eq(personReferences.orgId, orgId),
        eq(personReferences.personId, personId),
        eq(personReferences.active, true),
      ),
    )
    .orderBy(asc(personReferences.createdAt));
  const declared = await s.tx
    .select()
    .from(personDeclarations)
    .where(and(eq(personDeclarations.orgId, orgId), eq(personDeclarations.personId, personId)))
    .orderBy(desc(personDeclarations.declaredOn), desc(personDeclarations.createdAt));
  const latest = (kind: 'health' | 'legal') => {
    const row = declared.find((d) => d.kind === kind);
    return row
      ? { hasItems: row.hasItems, details: row.details, declaredOn: row.declaredOn }
      : null;
  };
  return {
    identityDocuments: docs.map((d) => ({
      id: d.id,
      kind: d.kind as IdentityDocumentView['kind'],
      last4: d.numberLast4,
      expiryDate: d.expiryDate,
      issuingCountry: d.issuingCountry,
    })),
    pfHistory: pf
      ? {
          previousMember: pf.previousMember,
          previousAccountLast4: pf.previousAccountLast4,
          previousEstablishment: pf.previousEstablishment,
          dateOfLeaving: pf.dateOfLeaving,
          schemeCertificateNo: pf.schemeCertificateNo,
          pensionWithdrawn: pf.pensionWithdrawn,
          internationalWorker: pf.internationalWorker,
          country: pf.country,
          effectiveFrom: pf.effectiveFrom,
        }
      : null,
    pensionMembers: members.filter((m) => m.kind === 'pension'),
    esiMembers: members.filter((m) => m.kind === 'esi'),
    references,
    declarations: { health: latest('health'), legal: latest('legal') },
  };
}

// ------------------------------------------------------------------------------ pre-joining marker

/**
 * Marks a person record as made before any employment (a candidate being onboarded). Such a person
 * stays out of the directory, people search and the command palette until an employment exists.
 * Idempotent.
 */
export async function markPreJoining(
  s: ScopedSession,
  personId: string,
  reason = 'onboarding',
): Promise<void> {
  await requireManage(s, personId);
  const [person] = await s.tx
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  if (!person) throw new NotFoundError();
  await s.tx
    .insert(personPreJoining)
    .values({ orgId: s.actor.orgId, personId, reason })
    .onConflictDoNothing();
}
