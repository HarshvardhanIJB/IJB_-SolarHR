import { z } from 'zod';
import { and, desc, eq, inArray, isNull } from '@solarhr/db/orm';
import {
  approvalRequests,
  onboardingConsents,
  onboardingItems,
  people,
  personBankAccounts,
  personIdentifiers,
  personIdentityDocuments,
} from '@solarhr/db';
import {
  ConflictError,
  getFieldCipher,
  isValidSensitive,
  maskSensitive,
  normalizeSensitive,
  ValidationError,
  withdrawRequest,
  type SensitiveKind,
} from '@solarhr/core';
import { recordConsent } from '@solarhr/core/documents';
import {
  AADHAAR_CONSENT_TYPE,
  BANK_CHANGE,
  IDENTIFIER_CHANGE,
  bankInput,
  parseInput,
  proposeBankAccount,
  proposeIdentifier,
  saveIdentityDocument,
  type IdentifierKind,
} from '@solarhr/module-people';
import { DRAFT_PURPOSE } from './permissions';
import { sessionToday, type CaseAccess } from './context';
import { getItem, markSaved } from './items';
import type { SectionModule } from './section-types';
import { wordingAsOf } from './settings';

/*
 * The sections that hold sealed values: identity numbers and the bank account. What the person types
 * is kept as one encrypted draft on the item (and a small plain "meta" with the last four characters,
 * so the screen can show it masked); nothing reaches the people record until the item is submitted,
 * so a half-finished step never puts a request in anyone's approval inbox. On submit the values are
 * proposed through the people module, which seals them again, checks the formats and duplicates and
 * opens its own approval (`people.identifier_change`, `people.bank_change`); the desk decides those.
 * After entry the person sees their own numbers masked to the last four.
 */

const own = (access: CaseAccess) => access.row.personId;
const orgOf = (access: CaseAccess) => access.s.actor.orgId;

type Json = Record<string, unknown>;

async function openDraft(access: CaseAccess, enc: string | null): Promise<Json> {
  if (!enc) return {};
  return JSON.parse(
    await getFieldCipher().decrypt(enc, { orgId: orgOf(access), purpose: DRAFT_PURPOSE }),
  ) as Json;
}
const sealDraft = (access: CaseAccess, draft: Json) =>
  getFieldCipher().encrypt(JSON.stringify(draft), { orgId: orgOf(access), purpose: DRAFT_PURPOSE });

const last4 = (value: string) => value.replace(/[^A-Za-z0-9]/g, '').slice(-4);

/** Withdraws the open approval requests of pending changes, so a new entry can replace them. */
async function withdrawPending(
  access: CaseAccess,
  entityType: string,
  rowIds: readonly string[],
): Promise<void> {
  if (rowIds.length === 0) return;
  const open = await access.s.tx
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, orgOf(access)),
        eq(approvalRequests.entityType, entityType),
        inArray(approvalRequests.entityId, [...rowIds]),
        inArray(approvalRequests.status, ['pending', 'sent_back']),
      ),
    );
  for (const request of open) {
    try {
      await withdrawRequest(access.writer, request.id, { comment: 'Replaced by a new entry.' });
    } catch {
      throw new ConflictError('errors.onboarding.changePending');
    }
  }
}

// ----------------------------------------------------------------------------------- identity

const NUMBER_KINDS = ['aadhaar', 'pan', 'uan', 'esic'] as const satisfies readonly IdentifierKind[];

const idDoc = z.strictObject({
  number: z.string().trim().min(5).max(30),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  issuingCountry: z.string().trim().max(60).nullable().optional(),
});

export const identityInput = z.strictObject({
  aadhaar: z.string().trim().max(20).nullable().optional(),
  pan: z.string().trim().max(20).nullable().optional(),
  uan: z.string().trim().max(20).nullable().optional(),
  esic: z.string().trim().max(20).nullable().optional(),
  passport: idDoc.nullable().optional(),
  drivingLicence: idDoc.nullable().optional(),
  /** The person ticked the wording on Aadhaar. */
  aadhaarConsent: z.boolean().optional(),
});

async function aadhaarConsented(access: CaseAccess): Promise<boolean> {
  const [row] = await access.s.tx
    .select({ id: onboardingConsents.id })
    .from(onboardingConsents)
    .where(
      and(eq(onboardingConsents.caseId, access.row.id), eq(onboardingConsents.kind, 'aadhaar')),
    );
  return !!row;
}

export interface IdentityNumber {
  masked: string;
  /** `draft` (typed, not sent), `pending` (waiting for approval) or `active` (approved). */
  state: 'draft' | 'pending' | 'active';
  recordId: string | null;
}

export interface IdentityView {
  /** The name on the record: the person the numbers belong to, shown beside the documents that prove them. */
  fullName: string;
  numbers: Record<IdentifierKind, IdentityNumber | null>;
  passport: {
    masked: string;
    expiryDate: string | null;
    issuingCountry: string | null;
    state: 'draft' | 'saved';
  } | null;
  drivingLicence: {
    masked: string;
    expiryDate: string | null;
    issuingCountry: string | null;
    state: 'draft' | 'saved';
  } | null;
  aadhaarConsent: boolean;
  wording: { id: string; version: string; title: string; body: string };
}

async function identityView(access: CaseAccess): Promise<IdentityView> {
  const item = await getItem(access, 'identity');
  const meta = (item.draftMeta ?? {}) as Record<string, unknown>;
  const rows = await access.s.tx
    .select()
    .from(personIdentifiers)
    .where(
      and(eq(personIdentifiers.orgId, orgOf(access)), eq(personIdentifiers.personId, own(access))),
    )
    .orderBy(desc(personIdentifiers.createdAt));
  const numbers = {} as IdentityView['numbers'];
  for (const kind of NUMBER_KINDS) {
    const draftLast4 = typeof meta[kind] === 'string' ? (meta[kind] as string) : null;
    const row = rows.find(
      (r) => r.kind === kind && (r.status === 'pending' || r.status === 'active'),
    );
    numbers[kind] = draftLast4
      ? { masked: maskSensitive(kind, draftLast4), state: 'draft', recordId: null }
      : row
        ? {
            masked: maskSensitive(kind, row.valueLast4),
            state: row.status === 'active' ? 'active' : 'pending',
            recordId: row.id,
          }
        : null;
  }
  const docs = await access.s.tx
    .select()
    .from(personIdentityDocuments)
    .where(
      and(
        eq(personIdentityDocuments.orgId, orgOf(access)),
        eq(personIdentityDocuments.personId, own(access)),
        isNull(personIdentityDocuments.effectiveTo),
      ),
    );
  const doc = (kind: 'passport' | 'driving_licence', metaKey: string) => {
    const d = meta[metaKey] as
      { last4: string; expiryDate: string; issuingCountry: string | null } | undefined;
    if (d)
      return {
        masked: `••••${d.last4}`,
        expiryDate: d.expiryDate,
        issuingCountry: d.issuingCountry ?? null,
        state: 'draft' as const,
      };
    const row = docs.find((r) => r.kind === kind);
    return row
      ? {
          masked: `••••${row.numberLast4}`,
          expiryDate: row.expiryDate,
          issuingCountry: row.issuingCountry,
          state: 'saved' as const,
        }
      : null;
  };
  const today = await sessionToday(access.s);
  const wording = await wordingAsOf(access.s.tx, orgOf(access), 'aadhaar', today);
  const [person] = await access.s.tx
    .select({ fullName: people.fullName })
    .from(people)
    .where(and(eq(people.orgId, orgOf(access)), eq(people.id, own(access))));
  return {
    fullName: person?.fullName ?? '',
    numbers,
    passport: doc('passport', 'passport'),
    drivingLicence: doc('driving_licence', 'drivingLicence'),
    aadhaarConsent: await aadhaarConsented(access),
    wording: { id: wording.id, version: wording.version, title: wording.title, body: wording.body },
  };
}

/** Records what the person agreed to about Aadhaar: the onboarding wording version and the platform's consent. */
async function recordAadhaarConsent(access: CaseAccess): Promise<void> {
  if (await aadhaarConsented(access)) return;
  const today = await sessionToday(access.s);
  const wording = await wordingAsOf(access.s.tx, orgOf(access), 'aadhaar', today);
  await access.s.tx.insert(onboardingConsents).values({
    orgId: orgOf(access),
    caseId: access.row.id,
    kind: 'aadhaar',
    wordingId: wording.id,
    recordedBy: access.userId,
    via: access.via,
  });
  // The people module collects an Aadhaar number only under the platform's recorded consent.
  await recordConsent(access.writer, {
    subjectUserId: own(access),
    typeKey: AADHAAR_CONSENT_TYPE,
    text: wording.body,
  });
}

const identity: SectionModule = {
  read: identityView,
  async save(access, raw) {
    const input = identityInput.parse(raw);
    const item = await getItem(access, 'identity', true);
    const draft = await openDraft(access, item.draftEnc);
    const meta: Json = { ...((item.draftMeta ?? {}) as Json) };
    for (const kind of NUMBER_KINDS) {
      const value = input[kind];
      if (value === undefined) continue;
      if (value === null || value === '') {
        delete draft[kind];
        delete meta[kind];
        continue;
      }
      const normalised = normalizeSensitive(kind as SensitiveKind, value);
      if (!isValidSensitive(kind as SensitiveKind, normalised))
        throw new ValidationError(`errors.onboarding.invalid.${kind}`);
      draft[kind] = normalised;
      meta[kind] = last4(normalised);
    }
    for (const [key, metaKey] of [
      ['passport', 'passport'],
      ['drivingLicence', 'drivingLicence'],
    ] as const) {
      const value = input[key];
      if (value === undefined) continue;
      if (value === null) {
        delete draft[key];
        delete meta[metaKey];
        continue;
      }
      draft[key] = value;
      meta[metaKey] = {
        last4: last4(value.number),
        expiryDate: value.expiryDate,
        issuingCountry: value.issuingCountry ?? null,
      };
    }
    if (input.aadhaarConsent) await recordAadhaarConsent(access);
    if (input.aadhaar && !(await aadhaarConsented(access)))
      throw new ValidationError('errors.onboarding.aadhaarConsent');
    await access.s.tx
      .update(onboardingItems)
      .set({ draftEnc: await sealDraft(access, draft), draftMeta: meta })
      .where(eq(onboardingItems.id, item.id));
    await markSaved(access, 'identity');
  },
  async problems(access) {
    const view = await identityView(access);
    const out: string[] = [];
    if (!view.numbers.pan) out.push('pan');
    if (!view.numbers.aadhaar) out.push('aadhaar');
    if (!view.aadhaarConsent) out.push('aadhaarConsent');
    return out;
  },
  async onSubmit(access) {
    const item = await getItem(access, 'identity', true);
    const draft = await openDraft(access, item.draftEnc);
    const today = await sessionToday(access.s);
    for (const kind of NUMBER_KINDS) {
      const value = draft[kind];
      if (typeof value !== 'string') continue;
      const pending = await access.s.tx
        .select({ id: personIdentifiers.id })
        .from(personIdentifiers)
        .where(
          and(
            eq(personIdentifiers.orgId, orgOf(access)),
            eq(personIdentifiers.personId, own(access)),
            eq(personIdentifiers.kind, kind),
            eq(personIdentifiers.status, 'pending'),
          ),
        );
      await withdrawPending(
        access,
        IDENTIFIER_CHANGE,
        pending.map((r) => r.id),
      );
      try {
        await proposeIdentifier(access.writer, own(access), { kind, value, effectiveFrom: today });
      } catch (error) {
        // The same number is already in force: nothing to approve.
        if (!(error instanceof ValidationError && error.code === 'errors.people.sameValue'))
          throw error;
      }
    }
    for (const [key, kind] of [
      ['passport', 'passport'],
      ['drivingLicence', 'driving_licence'],
    ] as const) {
      const doc = draft[key] as z.infer<typeof idDoc> | undefined;
      if (!doc) continue;
      await saveIdentityDocument(access.writer, own(access), {
        kind,
        number: doc.number,
        expiryDate: doc.expiryDate,
        issuingCountry: doc.issuingCountry ?? null,
        effectiveFrom: today,
      });
    }
    await access.s.tx
      .update(onboardingItems)
      .set({ draftEnc: null, draftMeta: null })
      .where(eq(onboardingItems.id, item.id));
  },
};

// ---------------------------------------------------------------------------------------- bank

export const bankDraftInput = z.strictObject({
  accountHolderName: z.string().trim().min(1).max(120),
  bankName: z.string().trim().min(1).max(120),
  branch: z.string().trim().max(120).nullable().optional(),
  ifsc: z.string().trim().max(20),
  micr: z.string().trim().max(12).nullable().optional(),
  accountType: z.enum(['savings', 'current']).default('savings'),
  accountNumber: z.string().trim().min(1).max(40),
});

export interface BankView {
  draft: {
    accountHolderName: string;
    bankName: string;
    branch: string | null;
    ifsc: string;
    micr: string | null;
    accountType: string;
    masked: string;
  } | null;
  filed: {
    accountHolderName: string;
    bankName: string;
    branch: string | null;
    ifsc: string;
    micr: string | null;
    accountType: string;
    masked: string;
    state: 'pending' | 'active';
    recordId: string;
  } | null;
}

async function bankView(access: CaseAccess): Promise<BankView> {
  const item = await getItem(access, 'bank');
  const meta = (item.draftMeta ?? null) as Record<string, string | null> | null;
  const [row] = await access.s.tx
    .select()
    .from(personBankAccounts)
    .where(
      and(
        eq(personBankAccounts.orgId, orgOf(access)),
        eq(personBankAccounts.personId, own(access)),
        inArray(personBankAccounts.status, ['pending', 'active']),
      ),
    )
    .orderBy(desc(personBankAccounts.createdAt))
    .limit(1);
  return {
    draft: meta
      ? {
          accountHolderName: String(meta.accountHolderName ?? ''),
          bankName: String(meta.bankName ?? ''),
          branch: meta.branch ?? null,
          ifsc: String(meta.ifsc ?? ''),
          micr: meta.micr ?? null,
          accountType: String(meta.accountType ?? 'savings'),
          masked: maskSensitive('bank_account', String(meta.last4 ?? '')),
        }
      : null,
    filed: row
      ? {
          accountHolderName: row.accountHolderName,
          bankName: row.bankName,
          branch: row.branch,
          ifsc: row.ifsc,
          micr: row.micr,
          accountType: row.accountType,
          masked: maskSensitive('bank_account', row.accountLast4),
          state: row.status === 'active' ? 'active' : 'pending',
          recordId: row.id,
        }
      : null,
  };
}

const bank: SectionModule = {
  read: bankView,
  async save(access, raw) {
    const input = bankDraftInput.parse(raw);
    const today = await sessionToday(access.s);
    // The same checks the people module makes on submission, so a typing slip shows at once.
    const checked = parseInput(bankInput, { ...input, effectiveFrom: today });
    const normalised = normalizeSensitive('bank_account', input.accountNumber);
    if (!isValidSensitive('bank_account', normalised))
      throw new ValidationError('errors.onboarding.invalid.bank_account');
    const item = await getItem(access, 'bank', true);
    await access.s.tx
      .update(onboardingItems)
      .set({
        draftEnc: await sealDraft(access, { ...checked, accountNumber: normalised }),
        draftMeta: {
          accountHolderName: checked.accountHolderName,
          bankName: checked.bankName,
          branch: checked.branch ?? null,
          ifsc: checked.ifsc,
          micr: checked.micr ?? null,
          accountType: checked.accountType,
          last4: last4(normalised),
        },
      })
      .where(eq(onboardingItems.id, item.id));
    await markSaved(access, 'bank');
  },
  async problems(access) {
    const view = await bankView(access);
    return view.draft || view.filed ? [] : ['bank'];
  },
  async onSubmit(access) {
    const item = await getItem(access, 'bank', true);
    if (!item.draftEnc) return;
    const draft = (await openDraft(access, item.draftEnc)) as Record<string, unknown>;
    const today = await sessionToday(access.s);
    const pending = await access.s.tx
      .select({ id: personBankAccounts.id })
      .from(personBankAccounts)
      .where(
        and(
          eq(personBankAccounts.orgId, orgOf(access)),
          eq(personBankAccounts.personId, own(access)),
          eq(personBankAccounts.status, 'pending'),
        ),
      );
    await withdrawPending(
      access,
      BANK_CHANGE,
      pending.map((r) => r.id),
    );
    try {
      await proposeBankAccount(access.writer, own(access), { ...draft, effectiveFrom: today });
    } catch (error) {
      if (!(error instanceof ValidationError && error.code === 'errors.people.sameValue'))
        throw error;
    }
    await access.s.tx
      .update(onboardingItems)
      .set({ draftEnc: null, draftMeta: null })
      .where(eq(onboardingItems.id, item.id));
  },
};

export const sealedSections: Record<string, SectionModule> = { identity, bank };
