import { and, asc, desc, eq, isNull } from '@solarhr/db/orm';
import {
  familyMembers,
  onboardingForms,
  onboardingItems,
  people,
  personAddresses,
  personDetails,
  personIdentifiers,
  personIdentityDocuments,
  personNominationMembers,
  personPfHistory,
  nominees,
  type FormKind,
} from '@solarhr/db';
import { getFieldCipher } from '@solarhr/core';
import { cancelSigningRequest } from '@solarhr/core/esign';
import { DRAFT_PURPOSE } from './permissions';
import { sessionToday, trustedSession, type CaseAccess } from './context';
import { buildFormData, DRAFT_NOTICE, fingerprint, FORM_ITEM_KEYS, type FormSource } from './forms';
import { loadSettings } from './settings';
import { getItem, moveItem } from './items';
import { addEvent } from './context';
import type { MergeData } from '@solarhr/core/templates';

/*
 * The statutory forms of a case: which generation is current, whether it was signed on the data as
 * it stands now, and the merge data built from the person's record. A form is signed on the data
 * it was made from; when that data changes, the signature no longer covers it and the form is
 * superseded, so the candidate sees the new form and signs again.
 */

export type FormRow = typeof onboardingForms.$inferSelect;

// The sealed envelopes of the people module are bound to these purposes (see its `sealed.ts` and `joiner.ts`).
const IDENTIFIER_PURPOSE = 'person_identifiers.value';
const IDENTITY_DOC_PURPOSE = 'person_identity_documents.number';
const PF_ACCOUNT_PURPOSE = 'person_pf_history.account';

export async function latestForm(access: CaseAccess, kind: FormKind): Promise<FormRow | null> {
  const [row] = await access.s.tx
    .select()
    .from(onboardingForms)
    .where(
      and(
        eq(onboardingForms.caseId, access.row.id),
        eq(onboardingForms.kind, kind),
        eq(onboardingForms.superseded, false),
      ),
    )
    .orderBy(desc(onboardingForms.createdAt))
    .limit(1);
  return row ?? null;
}

const orgOf = (access: CaseAccess) => access.s.actor.orgId;

async function identifierValue(access: CaseAccess, kind: 'uan' | 'esic'): Promise<string | null> {
  const cipher = getFieldCipher();
  const item = await getItem(access, 'identity');
  if (item.draftEnc) {
    const draft = JSON.parse(
      await cipher.decrypt(item.draftEnc, { orgId: orgOf(access), purpose: DRAFT_PURPOSE }),
    ) as Record<string, unknown>;
    if (typeof draft[kind] === 'string') return draft[kind] as string;
  }
  const [row] = await access.s.tx
    .select({ enc: personIdentifiers.valueEnc, status: personIdentifiers.status })
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, orgOf(access)),
        eq(personIdentifiers.personId, access.row.personId),
        eq(personIdentifiers.kind, kind),
      ),
    )
    .orderBy(desc(personIdentifiers.createdAt));
  if (!row || (row.status !== 'pending' && row.status !== 'active')) return null;
  return cipher.decrypt(row.enc, { orgId: orgOf(access), purpose: IDENTIFIER_PURPOSE });
}

/** What the person typed for the forms that is not a record of its own (relative's name, earlier insurer). */
export async function formNotes(access: CaseAccess): Promise<Record<string, string | null>> {
  const items = await access.s.tx
    .select({ key: onboardingItems.key, meta: onboardingItems.draftMeta })
    .from(onboardingItems)
    .where(eq(onboardingItems.caseId, access.row.id));
  const meta = (key: string) =>
    (items.find((i) => i.key === key)?.meta ?? {}) as Record<string, string | null>;
  return {
    relativeName: meta('pf_declaration').relativeName ?? null,
    relativeRelation: meta('pf_declaration').relativeRelation ?? null,
    previousEmployer: meta('esi_declaration').previousEmployer ?? null,
  };
}

/** The record as the forms read it. */
export async function formSource(access: CaseAccess): Promise<FormSource> {
  const org = orgOf(access);
  const personId = access.row.personId;
  const cipher = getFieldCipher();
  const [person] = await access.s.tx
    .select()
    .from(people)
    .where(and(eq(people.orgId, org), eq(people.id, personId)));
  const [details] = await access.s.tx
    .select()
    .from(personDetails)
    .where(and(eq(personDetails.orgId, org), eq(personDetails.personId, personId)));
  const addresses = await access.s.tx
    .select()
    .from(personAddresses)
    .where(
      and(
        eq(personAddresses.orgId, org),
        eq(personAddresses.personId, personId),
        isNull(personAddresses.effectiveTo),
      ),
    );
  const place =
    addresses.find((a) => a.kind === 'permanent') ?? addresses.find((a) => a.kind === 'current');
  const notes = await formNotes(access);
  const [pf] = await access.s.tx
    .select()
    .from(personPfHistory)
    .where(
      and(
        eq(personPfHistory.orgId, org),
        eq(personPfHistory.personId, personId),
        isNull(personPfHistory.effectiveTo),
      ),
    );
  const [passport] = await access.s.tx
    .select()
    .from(personIdentityDocuments)
    .where(
      and(
        eq(personIdentityDocuments.orgId, org),
        eq(personIdentityDocuments.personId, personId),
        eq(personIdentityDocuments.kind, 'passport'),
        isNull(personIdentityDocuments.effectiveTo),
      ),
    );
  const nomineeRows = await access.s.tx
    .select()
    .from(nominees)
    .where(
      and(eq(nominees.orgId, org), eq(nominees.personId, personId), isNull(nominees.effectiveTo)),
    )
    .orderBy(asc(nominees.createdAt));
  const members = await access.s.tx
    .select()
    .from(personNominationMembers)
    .where(
      and(
        eq(personNominationMembers.orgId, org),
        eq(personNominationMembers.personId, personId),
        isNull(personNominationMembers.effectiveTo),
      ),
    )
    .orderBy(asc(personNominationMembers.createdAt));
  const nominee = (type: 'pf' | 'gratuity') =>
    nomineeRows
      .filter((n) => n.nominationType === type)
      .map((n) => ({
        fullName: n.fullName,
        relation: n.relation,
        dateOfBirth: n.dateOfBirth,
        shareBp: n.shareBp,
        guardianName: n.guardianName,
        guardianRelation: n.guardianRelation,
      }));
  const member = (kind: 'pension' | 'esi') =>
    members
      .filter((m) => m.kind === kind)
      .map((m) => ({
        fullName: m.fullName,
        relation: m.relation,
        dateOfBirth: m.dateOfBirth,
        residingWithMember: m.residingWithMember,
        residence: m.residence,
      }));
  const today = await sessionToday(access.s);
  return {
    person: {
      fullName: person?.fullName ?? '',
      relativeName: notes.relativeName ?? null,
      relativeRelation: notes.relativeRelation ?? null,
      dateOfBirth: details?.dateOfBirth ?? null,
      gender: details?.gender ?? null,
      maritalStatus: details?.maritalStatus ?? null,
      address: place
        ? [place.line1, place.line2, `${place.city} ${place.pincode}`].filter(Boolean).join(', ')
        : null,
      dateOfJoining: access.row.joiningDate,
      mobile: person?.phone ?? null,
      email: details?.personalEmail ?? null,
    },
    uan: await identifierValue(access, 'uan'),
    esicNumber: await identifierValue(access, 'esic'),
    pf: pf
      ? {
          previousMember: pf.previousMember,
          previousAccount: pf.previousAccountEnc
            ? await cipher.decrypt(pf.previousAccountEnc, {
                orgId: org,
                purpose: PF_ACCOUNT_PURPOSE,
              })
            : null,
          previousEstablishment: pf.previousEstablishment,
          dateOfLeaving: pf.dateOfLeaving,
          schemeCertificateNo: pf.schemeCertificateNo,
          pensionWithdrawn: pf.pensionWithdrawn,
          internationalWorker: pf.internationalWorker,
          country: pf.country,
        }
      : null,
    passport: passport
      ? {
          number: await cipher.decrypt(passport.numberEnc, {
            orgId: org,
            purpose: IDENTITY_DOC_PURPOSE,
          }),
          expiryDate: passport.expiryDate,
        }
      : null,
    pfNominees: nominee('pf'),
    gratuityNominees: nominee('gratuity'),
    pensionMembers: member('pension'),
    esiMembers: member('esi'),
    previousEmployer: notes.previousEmployer ?? null,
    signedOn: today,
  };
}

/** The merge data of a form now, and its fingerprint (the signing date is not part of it). */
export async function currentFormData(
  access: CaseAccess,
  kind: FormKind,
): Promise<{ data: MergeData; hash: string }> {
  const source = await formSource(access);
  const settings = await loadSettings(access.s.tx, access.s.actor.orgId);
  const data: MergeData = {
    ...buildFormData(kind, source),
    draftNotice: settings.confirmedForms.includes(kind) ? '' : DRAFT_NOTICE,
  };
  const stable: MergeData = { ...data };
  delete stable.signedOn;
  // What the page says about its own standing is not an answer anybody signed.
  delete stable.draftNotice;
  return { data, hash: fingerprint(stable) };
}

export interface FormStatus {
  id: string | null;
  renderState: FormRow['renderState'] | null;
  signState: FormRow['signState'] | null;
  /** The form that exists no longer matches the record. */
  stale: boolean;
  /** A signed (or paper) form that covers the record as it is now. */
  signedCurrent: boolean;
  signingRequestId: string | null;
  signedAt: string | null;
}

export async function formStatus(access: CaseAccess, kind: FormKind): Promise<FormStatus> {
  const row = await latestForm(access, kind);
  if (!row)
    return {
      id: null,
      renderState: null,
      signState: null,
      stale: false,
      signedCurrent: false,
      signingRequestId: null,
      signedAt: null,
    };
  const { hash } = await currentFormData(access, kind);
  const stale = row.dataHash !== hash;
  return {
    id: row.id,
    renderState: row.renderState,
    signState: row.signState,
    stale,
    signedCurrent: !stale && (row.signState === 'signed' || row.signState === 'paper'),
    signingRequestId: row.signingRequestId,
    signedAt: row.signedAt?.toISOString() ?? null,
  };
}

/** Supersedes a form (the data changed): a pending signing request is cancelled. */
export async function supersedeForm(
  access: CaseAccess,
  form: FormRow,
  reason: string,
): Promise<void> {
  await access.s.tx
    .update(onboardingForms)
    .set({ superseded: true })
    .where(eq(onboardingForms.id, form.id));
  if (form.signingRequestId && form.signState === 'unsigned') {
    try {
      await cancelSigningRequest(trustedSession(access.s), {
        requestId: form.signingRequestId,
        reason,
      });
    } catch {
      // Already closed (signed, expired or cancelled): nothing to cancel.
    }
  }
}

/**
 * After any section was written: forms whose data no longer matches are superseded, and a form item
 * that was waiting for a decision goes back to the candidate to be signed again. Accepted items stay
 * locked; HR reopens them if the record has to change.
 */
export async function refreshForms(access: CaseAccess): Promise<void> {
  for (const kind of Object.keys(FORM_ITEM_KEYS) as FormKind[]) {
    const row = await latestForm(access, kind);
    if (!row) continue;
    const { hash } = await currentFormData(access, kind);
    if (row.dataHash === hash) continue;
    await supersedeForm(access, row, 'The details changed before the form was signed.');
    const [item] = await access.s.tx
      .select()
      .from(onboardingItems)
      .where(
        and(
          eq(onboardingItems.caseId, access.row.id),
          eq(onboardingItems.key, FORM_ITEM_KEYS[kind]),
        ),
      );
    if (item && item.status === 'submitted') {
      await moveItem(access, item, { action: 'save', detail: { reason: 'form_stale' } });
    }
    await addEvent(access.s, {
      caseId: access.row.id,
      itemId: item?.id ?? null,
      kind: 'form_stale',
      detail: { kind },
    });
  }
}

export const familyOptions = async (access: CaseAccess) =>
  (
    await access.s.tx
      .select()
      .from(familyMembers)
      .where(
        and(
          eq(familyMembers.orgId, orgOf(access)),
          eq(familyMembers.personId, access.row.personId),
          eq(familyMembers.active, true),
        ),
      )
      .orderBy(asc(familyMembers.createdAt))
  ).map((m) => ({
    id: m.id,
    fullName: m.fullName,
    relation: m.relation,
    dateOfBirth: m.dateOfBirth,
  }));
