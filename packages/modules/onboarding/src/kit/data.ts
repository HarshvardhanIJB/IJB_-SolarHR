import { and, asc, desc, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  educationRecords,
  emergencyContacts,
  employmentDetails,
  employments,
  familyMembers,
  legalEntities,
  nominees,
  onboardingConsents,
  onboardingItems,
  onboardingKitAnswers,
  onboardingTax,
  people,
  personAddresses,
  personBankAccounts,
  personDeclarations,
  personDetails,
  personIdentifiers,
  personIdentityDocuments,
  personNominationMembers,
  personPfHistory,
  personReferences,
  priorExperiences,
} from '@solarhr/db';
import { getFieldCipher } from '@solarhr/core';
import { formatRupees, hashMergeData, type MergeData } from '@solarhr/core/templates';
import { managerOf } from '@solarhr/module-org';
import { DRAFT_PURPOSE, TAX_HEADS_PURPOSE, TAX_PREVIOUS_PURPOSE } from '../permissions';
import { sessionToday, trustedSession, type CaseAccess } from '../context';
import { formNotes } from '../form-state';
import { taxHeadsAsOf } from '../settings';
import { sealedAs } from './answers';
import { shapeSealed } from './shapes';
import type { AnswerDef } from './model';
import { shareText } from '../nominations';
import type { Party } from './model';
import type { KitData, KitRow } from './render';
import { readKitSources } from './sources';

/*
 * The record as the company's forms read it. One read of everything the case knows: the person's
 * details and lists, the sealed numbers (by their last four unless a print asks for a number in
 * full), the company's own answers, and what other modules add. Called only after the caller's
 * access to the case was checked.
 */

// The sealed envelopes of the people module are bound to these purposes (see its `sealed.ts` and `joiner.ts`).
const IDENTIFIER_PURPOSE = 'person_identifiers.value';
const BANK_PURPOSE = 'person_bank_accounts.account';
const IDENTITY_DOC_PURPOSE = 'person_identity_documents.number';
const PF_ACCOUNT_PURPOSE = 'person_pf_history.account';
export const KIT_ANSWERS_PURPOSE = 'onboarding_kit_answers.values';

export interface LoadOptions {
  /** The sealed answers a print carries in full (`identity.pan`). Nothing is opened in full otherwise. */
  full?: ReadonlySet<string>;
  /** The company's own questions, for the ones whose answers are sealed. */
  answers?: readonly AnswerDef[];
}

const mask = (last4: string) => `•••• ${last4}`;
const last4Of = (value: string) => value.replace(/[^A-Za-z0-9]/g, '').slice(-4);
const slug = (...parts: (string | number | null | undefined)[]) =>
  parts
    .map((p) =>
      String(p ?? '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' '),
    )
    .join('|')
    .replace(/#/g, '');
const yesNo = (value: boolean | null | undefined) =>
  value === null || value === undefined ? null : value ? 'yes' : 'no';

/** Two rows that would share a name are told apart by their place in the list. */
/**
 * A row's key goes where the row's words must not: an office signer's sheet, the stored record of
 * what was printed, a field's name on a screen. It is a keyed hash of what names the row, so it
 * stays the same while the row does and says nothing.
 */
function keyed(rows: { key: string; fields: KitRow['fields'] }[]): KitRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const key = `r${hashMergeData({ row: row.key } as MergeData).slice(0, 20)}`;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return { ...row, key: n === 1 ? key : `${key}-${n}` };
  });
}

function age(dateOfBirth: string | null, today: string): string | null {
  if (!dateOfBirth) return null;
  const years =
    Number(today.slice(0, 4)) -
    Number(dateOfBirth.slice(0, 4)) -
    (today.slice(5) < dateOfBirth.slice(5) ? 1 : 0);
  return String(Math.max(0, years));
}

/** The company's own answers of a case, per filler, unsealed. */
export async function readOwnAnswers(
  access: CaseAccess,
  parties?: readonly Party[],
): Promise<Partial<Record<Party, Record<string, string>>>> {
  const orgId = access.s.actor.orgId;
  const rows = await access.s.tx
    .select()
    .from(onboardingKitAnswers)
    .where(
      and(
        eq(onboardingKitAnswers.orgId, orgId),
        eq(onboardingKitAnswers.caseId, access.row.id),
        ...(parties ? [inArray(onboardingKitAnswers.party, [...parties])] : []),
      ),
    );
  const out: Partial<Record<Party, Record<string, string>>> = {};
  for (const row of rows) {
    out[row.party as Party] = JSON.parse(
      await getFieldCipher().decrypt(row.valuesEnc, { orgId, purpose: KIT_ANSWERS_PURPOSE }),
    ) as Record<string, string>;
  }
  return out;
}

export async function loadKitData(access: CaseAccess, options: LoadOptions = {}): Promise<KitData> {
  const orgId = access.s.actor.orgId;
  const personId = access.row.personId;
  const caseId = access.row.id;
  const tx = access.s.tx;
  const cipher = getFieldCipher();
  const full = options.full ?? new Set<string>();
  const data: KitData = { values: {}, masked: {}, rows: {} };
  const set = (key: string, value: string | null | undefined) => {
    data.values[key] = value === undefined || value === '' ? null : value;
  };
  /** A sealed number: its masked form always, the number itself only when a print asked for it. */
  const sealed = async (
    key: string,
    last4: string,
    open: () => Promise<string> | string,
  ): Promise<void> => {
    data.masked[key] = mask(last4);
    if (full.has(key)) data.values[key] = await open();
  };
  const today = await sessionToday(access.s);

  // ---------------------------------------------------------------- the person
  const [person] = await tx
    .select()
    .from(people)
    .where(and(eq(people.orgId, orgId), eq(people.id, personId)));
  const [details] = await tx
    .select()
    .from(personDetails)
    .where(and(eq(personDetails.orgId, orgId), eq(personDetails.personId, personId)));
  set('person.fullName', person?.fullName);
  set('person.preferredName', details?.preferredName);
  set('person.mobile', person?.phone);
  set('person.alternatePhone', details?.alternatePhone);
  set('person.email', details?.personalEmail);
  set('person.dateOfBirth', details?.dateOfBirth);
  set('person.gender', details?.gender);
  set('person.maritalStatus', details?.maritalStatus);
  set('person.dateOfMarriage', details?.dateOfMarriage);
  set('person.bloodGroup', details?.bloodGroup);
  set('person.nationality', details?.nationality);

  // ---------------------------------------------------------------- addresses
  const addresses = await tx
    .select()
    .from(personAddresses)
    .where(
      and(
        eq(personAddresses.orgId, orgId),
        eq(personAddresses.personId, personId),
        isNull(personAddresses.effectiveTo),
      ),
    );
  const lineOf = (a: (typeof addresses)[number] | undefined) =>
    a ? [a.line1, a.line2, a.city, a.stateCode].filter(Boolean).join(', ') : null;
  const current = addresses.find((a) => a.kind === 'current');
  const permanent = addresses.find((a) => a.kind === 'permanent');
  set('address.current', lineOf(current));
  set('address.currentPincode', current?.pincode);
  set('address.permanent', lineOf(permanent));
  set('address.permanentPincode', permanent?.pincode);
  set('address.permanentCity', permanent?.city);
  set(
    'address.sameAsCurrent',
    current && permanent
      ? yesNo(lineOf(current) === lineOf(permanent) && current.pincode === permanent.pincode)
      : null,
  );

  // ---------------------------------------------------------------- lists
  const emergency = await tx
    .select()
    .from(emergencyContacts)
    .where(
      and(
        eq(emergencyContacts.orgId, orgId),
        eq(emergencyContacts.personId, personId),
        eq(emergencyContacts.active, true),
      ),
    )
    .orderBy(asc(emergencyContacts.priority), asc(emergencyContacts.createdAt));
  data.rows.emergency = keyed(
    emergency.map((e) => ({
      key: slug(e.fullName),
      fields: {
        name: e.fullName,
        relation: e.relation,
        phone: e.phone,
        alternatePhone: e.alternatePhone,
      },
    })),
  );
  const family = await tx
    .select()
    .from(familyMembers)
    .where(
      and(
        eq(familyMembers.orgId, orgId),
        eq(familyMembers.personId, personId),
        eq(familyMembers.active, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt));
  data.rows.family = keyed(
    family.map((m) => ({
      key: slug(m.fullName, m.relation),
      fields: {
        name: m.fullName,
        relation: m.relation,
        dateOfBirth: m.dateOfBirth,
        age: age(m.dateOfBirth, today),
        dependent: m.isDependent ? 'Yes' : 'No',
        occupation: m.occupation,
      },
    })),
  );
  const relative = (relation: string) => family.find((m) => m.relation === relation)?.fullName;
  const notes = await formNotes(access);
  set('person.fatherName', relative('father'));
  set('person.motherName', relative('mother'));
  set('person.spouseName', relative('spouse'));
  const parentOrSpouse = notes.relativeName ?? relative('father') ?? relative('spouse');
  set('person.parentOrSpouseName', parentOrSpouse);
  // The provident fund step notes it as the statutory form words it (`Father`, `Husband`).
  set(
    'person.relativeRelation',
    notes.relativeRelation?.toLowerCase() ??
      (relative('father') ? 'father' : parentOrSpouse ? 'spouse' : null),
  );
  // What a letter strikes its "son / daughter / spouse of" down to.
  const relation = data.values['person.relativeRelation'];
  const gender = data.values['person.gender'];
  const child = gender === 'female' ? 'daughter' : gender === 'male' ? 'son' : 'child';
  set('person.relationWord', relation ? (relation === 'father' ? child : 'spouse') : null);
  const education = await tx
    .select()
    .from(educationRecords)
    .where(
      and(
        eq(educationRecords.orgId, orgId),
        eq(educationRecords.personId, personId),
        eq(educationRecords.active, true),
      ),
    )
    .orderBy(asc(educationRecords.yearOfPassing), asc(educationRecords.createdAt));
  data.rows.education = keyed(
    education.map((e) => ({
      key: slug(e.level, e.qualification),
      fields: {
        level: e.level,
        qualification: e.qualification,
        institution: e.institution,
        board: e.boardOrUniversity,
        year: e.yearOfPassing === null ? null : String(e.yearOfPassing),
        result: e.result,
      },
    })),
  );
  const experience = await tx
    .select()
    .from(priorExperiences)
    .where(
      and(
        eq(priorExperiences.orgId, orgId),
        eq(priorExperiences.personId, personId),
        eq(priorExperiences.active, true),
      ),
    )
    .orderBy(desc(priorExperiences.fromDate));
  const monthYear = (iso: string | null) => (iso ? `${iso.slice(5, 7)}/${iso.slice(0, 4)}` : null);
  data.rows.experience = keyed(
    experience.map((e) => ({
      key: slug(e.employer, e.fromDate),
      fields: {
        employer: e.employer,
        designation: e.designation,
        from: monthYear(e.fromDate),
        to: monthYear(e.toDate),
        reason: e.reasonForLeaving,
      },
    })),
  );
  const references = await tx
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
  data.rows.references = keyed(
    references.map((r) => ({
      key: slug(r.fullName),
      fields: {
        name: r.fullName,
        organisation: r.organisation,
        relation: r.relationship,
        phone: r.phone,
        email: r.email,
      },
    })),
  );

  // ---------------------------------------------------------------- identity numbers
  const items = await tx
    .select({
      key: onboardingItems.key,
      meta: onboardingItems.draftMeta,
      enc: onboardingItems.draftEnc,
    })
    .from(onboardingItems)
    .where(eq(onboardingItems.caseId, caseId));
  const draftOf = async (key: 'identity' | 'bank') => {
    const item = items.find((i) => i.key === key);
    return item?.enc
      ? (JSON.parse(await cipher.decrypt(item.enc, { orgId, purpose: DRAFT_PURPOSE })) as Record<
          string,
          unknown
        >)
      : {};
  };
  const identityDraft = await draftOf('identity');
  const identifiers = await tx
    .select()
    .from(personIdentifiers)
    .where(
      and(
        eq(personIdentifiers.orgId, orgId),
        eq(personIdentifiers.personId, personId),
        inArray(personIdentifiers.status, ['pending', 'active']),
      ),
    )
    .orderBy(desc(personIdentifiers.createdAt));
  for (const kind of ['aadhaar', 'pan', 'uan', 'esic'] as const) {
    const draft = identityDraft[kind];
    if (typeof draft === 'string') {
      await sealed(`identity.${kind}`, last4Of(draft), () => draft);
      continue;
    }
    const row = identifiers.find((r) => r.kind === kind);
    if (row) {
      await sealed(`identity.${kind}`, row.valueLast4, () =>
        cipher.decrypt(row.valueEnc, { orgId, purpose: IDENTIFIER_PURPOSE }),
      );
    }
  }
  const documents = await tx
    .select()
    .from(personIdentityDocuments)
    .where(
      and(
        eq(personIdentityDocuments.orgId, orgId),
        eq(personIdentityDocuments.personId, personId),
        isNull(personIdentityDocuments.effectiveTo),
      ),
    );
  for (const [ref, kind, draftKey] of [
    ['identity.passport', 'passport', 'passport'],
    ['identity.licence', 'driving_licence', 'drivingLicence'],
  ] as const) {
    const draft = identityDraft[draftKey] as { number: string; expiryDate: string } | undefined;
    const row = documents.find((d) => d.kind === kind);
    if (draft) {
      await sealed(ref, last4Of(draft.number), () => draft.number);
      set(`${ref}Expiry`, draft.expiryDate);
    } else if (row) {
      await sealed(ref, row.numberLast4, () =>
        cipher.decrypt(row.numberEnc, { orgId, purpose: IDENTITY_DOC_PURPOSE }),
      );
      set(`${ref}Expiry`, row.expiryDate);
    }
  }

  // ---------------------------------------------------------------- bank
  const bankDraft = (await draftOf('bank')) as Record<string, string | undefined>;
  const [filed] = await tx
    .select()
    .from(personBankAccounts)
    .where(
      and(
        eq(personBankAccounts.orgId, orgId),
        eq(personBankAccounts.personId, personId),
        inArray(personBankAccounts.status, ['pending', 'active']),
      ),
    )
    .orderBy(desc(personBankAccounts.createdAt))
    .limit(1);
  const account = bankDraft.accountNumber
    ? {
        holder: bankDraft.accountHolderName,
        name: bankDraft.bankName,
        branch: bankDraft.branch,
        ifsc: bankDraft.ifsc,
        micr: bankDraft.micr,
        type: bankDraft.accountType,
      }
    : filed
      ? {
          holder: filed.accountHolderName,
          name: filed.bankName,
          branch: filed.branch,
          ifsc: filed.ifsc,
          micr: filed.micr,
          type: filed.accountType,
        }
      : null;
  if (account) {
    set('bank.holder', account.holder);
    set('bank.name', account.name);
    set('bank.branch', account.branch);
    set('bank.ifsc', account.ifsc);
    set('bank.micr', account.micr);
    set('bank.accountType', account.type);
    const draft = bankDraft.accountNumber;
    if (draft) await sealed('bank.account', last4Of(draft), () => draft);
    else if (filed)
      await sealed('bank.account', filed.accountLast4, () =>
        cipher.decrypt(filed.accountEnc, { orgId, purpose: BANK_PURPOSE }),
      );
  }

  // ---------------------------------------------------------------- provident fund, nominations
  const [pf] = await tx
    .select()
    .from(personPfHistory)
    .where(
      and(
        eq(personPfHistory.orgId, orgId),
        eq(personPfHistory.personId, personId),
        isNull(personPfHistory.effectiveTo),
      ),
    );
  if (pf) {
    set('pf.previousMember', yesNo(pf.previousMember));
    set('pf.previousPensionMember', yesNo(pf.previousMember));
    set('pf.previousEstablishment', pf.previousEstablishment);
    set('pf.dateOfLeaving', pf.dateOfLeaving);
    set('pf.schemeCertificateNo', pf.schemeCertificateNo);
    set('pf.internationalWorker', yesNo(pf.internationalWorker));
    set('pf.country', pf.country);
    const sealedAccount = pf.previousAccountEnc;
    if (sealedAccount && pf.previousAccountLast4) {
      await sealed('pf.previousAccount', pf.previousAccountLast4, () =>
        cipher.decrypt(sealedAccount, { orgId, purpose: PF_ACCOUNT_PURPOSE }),
      );
    }
  }
  const nomineeRows = await tx
    .select()
    .from(nominees)
    .where(
      and(eq(nominees.orgId, orgId), eq(nominees.personId, personId), isNull(nominees.effectiveTo)),
    )
    .orderBy(asc(nominees.createdAt));
  for (const [source, type] of [
    ['pfNominees', 'pf'],
    ['gratuityNominees', 'gratuity'],
  ] as const) {
    data.rows[source] = keyed(
      nomineeRows
        .filter((n) => n.nominationType === type)
        .map((n) => ({
          key: slug(n.fullName),
          fields: {
            name: n.fullName,
            relation: n.relation,
            dateOfBirth: n.dateOfBirth,
            age: age(n.dateOfBirth, today),
            share: shareText(n.shareBp),
            guardian: [n.guardianName, n.guardianRelation && `(${n.guardianRelation})`]
              .filter(Boolean)
              .join(' '),
            guardianAddress: n.guardianAddress,
          },
        })),
    );
  }
  const members = await tx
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
  for (const [source, kind] of [
    ['pensionFamily', 'pension'],
    ['esiFamily', 'esi'],
  ] as const) {
    data.rows[source] = keyed(
      members
        .filter((m) => m.kind === kind)
        .map((m) => ({
          key: slug(m.fullName, m.relation),
          fields: {
            name: m.fullName,
            relation: m.relation,
            dateOfBirth: m.dateOfBirth,
            age: age(m.dateOfBirth, today),
            residing: m.residingWithMember === null ? null : m.residingWithMember ? 'Yes' : 'No',
            residence: m.residence,
          },
        })),
    );
  }

  // ---------------------------------------------------------------- declarations and consents
  const declared = await tx
    .select()
    .from(personDeclarations)
    .where(and(eq(personDeclarations.orgId, orgId), eq(personDeclarations.personId, personId)))
    .orderBy(desc(personDeclarations.declaredOn), desc(personDeclarations.createdAt));
  for (const [kind, has, detail] of [
    ['health', 'health.hasConditions', 'health.details'],
    ['legal', 'legal.hasRecord', 'legal.details'],
  ] as const) {
    const row = declared.find((d) => d.kind === kind);
    if (!row) continue;
    set(has, yesNo(row.hasItems));
    set(detail, row.details);
  }
  const consents = await tx
    .select({ kind: onboardingConsents.kind })
    .from(onboardingConsents)
    .where(eq(onboardingConsents.caseId, caseId));
  set('consent.background', yesNo(consents.some((c) => c.kind === 'background_verification')));
  set('consent.data', yesNo(consents.some((c) => c.kind === 'data_protection')));

  // ---------------------------------------------------------------- tax (the joining year's choice)
  const [tax] = await tx.select().from(onboardingTax).where(eq(onboardingTax.caseId, caseId));
  if (tax) {
    set('tax.regime', tax.regime);
    set('tax.previousEmployer', tax.previousEmployerName);
    const openJson = async (enc: string, purpose: string) =>
      JSON.parse(await cipher.decrypt(enc, { orgId, purpose })) as Record<string, string>;
    // Amounts are pay: they print only where the print was asked for them.
    if (tax.previousEnc) {
      data.masked['tax.previousIncome'] = '••••';
      data.masked['tax.previousTaxDeducted'] = '••••';
      if (full.has('tax.previousIncome') || full.has('tax.previousTaxDeducted')) {
        const previous = await openJson(tax.previousEnc, TAX_PREVIOUS_PURPOSE);
        set('tax.previousIncome', previous.income);
        set('tax.previousTaxDeducted', previous.taxDeducted);
      }
    }
    if (tax.headsEnc) {
      const heads = await openJson(tax.headsEnc, TAX_HEADS_PURPOSE);
      const known = await taxHeadsAsOf(tx, orgId, today);
      data.rows.taxHeads = known
        .filter((h) => heads[h.key] !== undefined)
        .map((h) => ({
          key: h.key,
          fields: { head: h.label, key: h.key, amount: '••••' },
          ...(full.has('tax.heads') ? { sealed: { amount: rupees(heads[h.key]!) } } : {}),
        }));
    }
  }

  // ---------------------------------------------------------------- the job
  const facts = access.row.facts as {
    positionTitle?: string;
    departmentName?: string;
    locationName?: string | null;
    postingKind?: string | null;
    joinsMidYear?: boolean;
    esiApplies?: boolean;
  };
  set('job.designation', facts.positionTitle);
  set('job.department', facts.departmentName);
  set('job.location', facts.locationName);
  set('job.postingKind', facts.postingKind);
  set('job.joiningDate', access.row.joiningDate);
  set('job.firstJob', yesNo(access.row.firstJob));
  set('job.joinsMidYear', yesNo(facts.joinsMidYear));
  set('job.esiApplies', yesNo(facts.esiApplies));
  set('kit.today', today);
  if (access.row.legalEntityId) {
    const [entity] = await tx
      .select({ name: legalEntities.legalName })
      .from(legalEntities)
      .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, access.row.legalEntityId)));
    set('job.entity', entity?.name);
  }
  const [code] = await tx
    .select({ code: employmentDetails.employeeCode })
    .from(employments)
    .innerJoin(employmentDetails, eq(employmentDetails.employmentId, employments.id))
    .where(and(eq(employments.orgId, orgId), eq(employments.personId, personId)))
    .orderBy(desc(employments.startDate))
    .limit(1);
  set('job.employeeCode', code?.code);
  const trusted = trustedSession(access.s);
  const { manager } = await managerOf(trusted, access.row.positionId, access.row.joiningDate);
  set('job.managerName', manager?.holder?.fullName);

  // ---------------------------------------------------------------- other modules, own answers
  const extra = await readKitSources(trusted, { caseId, personId });
  for (const [key, value] of Object.entries(extra.values ?? {})) set(key, value);
  Object.assign(data.rows, extra.rows);
  const own = await readOwnAnswers(access);
  const defs = new Map((options.answers ?? []).map((def) => [`own.${def.key}`, def]));
  for (const values of Object.values(own)) {
    Object.assign(data.values, values);
    // Opened like the built-in sealed values, for the fingerprint; a page shows the mask unless the
    // form is approved to print it and the reader may have it.
    for (const [key, value] of Object.entries(values)) {
      const def = defs.get(key.split('#')[0]!);
      // By its question, or else by what was written (an account number under an odd name).
      const secret =
        def && (sealedAs(def) ?? (def.secret === 'none' ? null : shapeSealed(def, value)));
      if (secret && value) data.masked[key] = secret === 'amount' ? '••••' : mask(last4Of(value));
    }
  }
  return data;
}

const rupees = (paise: string) => (/^\d+$/.test(paise) ? formatRupees(BigInt(paise)) : paise);
