import { and, asc, eq, lt, sql } from '@solarhr/db/orm';
import {
  legalEntities,
  onboardingCases,
  onboardingForms,
  type Database,
  type FormKind,
} from '@solarhr/db';
import {
  ConflictError,
  DomainError,
  getFieldCipher,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession,
} from '@solarhr/core';
import {
  assertSignatureMethodAccepted,
  createSigningRequest,
  requestSigningDownload,
  signDocument,
} from '@solarhr/core/esign';
import {
  buildDocumentHtml,
  generateDocument,
  getPublishedVersion,
  mergeTemplate,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import {
  AUDIT,
  CASE_OWNER_TYPE,
  DOCUMENT_TYPES,
  FORM_DATA_PURPOSE,
  FORM_TEMPLATES,
} from './permissions';
import { addEvent, orgToday, trustedSession, type CaseAccess } from './context';
import {
  currentFormData,
  formStatus,
  latestForm,
  supersedeForm,
  type FormStatus,
} from './form-state';
import { FORM_ITEM_KEYS, FORM_TITLES, withDraftNotice } from './forms';
import { getItem, IncompleteError, markSaved } from './items';
import { listItemDocuments } from './files';
import { loadSettings } from './settings';
import { dataProblems } from './sections-forms';
import { submitSection } from './sections';
import { releaseLostParts } from './kit/entry';
import { runKitSweep } from './kit/renders';

/*
 * The statutory declarations as documents (ONB-04). The merge data is built from the record and sealed
 * with the form; a worker makes the PDF from the published core template and opens a signing request
 * with the candidate as the one signer; the candidate previews the form here and signs with core's
 * e-signature (the signer is always the session's own user). Where signing online is not possible, HR
 * files the form signed on paper and records that it did so; those entries are marked as entered by HR
 * and wait for a different person to accept them.
 */

const orgOf = (access: CaseAccess) => access.s.actor.orgId;

/** Makes the form of this kind ready to preview and sign (or reuses the current one). */
export async function prepareForm(access: CaseAccess, kind: FormKind): Promise<FormStatus> {
  const problems = await dataProblems(access, kind);
  if (problems.length > 0) throw new IncompleteError(problems);
  const itemKey = FORM_ITEM_KEYS[kind];
  const item = await getItem(access, itemKey, true);
  if (item.status === 'accepted') throw new ConflictError('errors.onboarding.itemLocked');
  if (item.status === 'not_started' || item.status === 'rejected') await markSaved(access, itemKey);
  const { data, hash } = await currentFormData(access, kind);
  let form = await latestForm(access, kind);
  if (form && form.dataHash !== hash) {
    await supersedeForm(access, form, 'The details changed before the form was signed.');
    form = null;
  }
  if (!form) {
    await access.s.tx.insert(onboardingForms).values({
      orgId: orgOf(access),
      caseId: access.row.id,
      itemId: item.id,
      kind,
      dataHash: hash,
      dataEnc: await getFieldCipher().encrypt(JSON.stringify(data), {
        orgId: orgOf(access),
        purpose: FORM_DATA_PURPOSE,
      }),
    });
    await addEvent(access.s, {
      caseId: access.row.id,
      itemId: item.id,
      kind: 'form_prepared',
      detail: { kind },
    });
    await access.s.audit({
      action: 'onboarding.form.prepare',
      entityType: AUDIT.form,
      entityId: item.id,
      metadata: { caseId: access.row.id, kind },
    });
  }
  return formStatus(access, kind);
}

async function entityLetter(ex: ScopedSession['tx'], orgId: string, id: string | null) {
  if (!id) return { legalName: 'The company', addressLines: [] as string[] };
  const [row] = await ex
    .select()
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, id)));
  if (!row) return { legalName: 'The company', addressLines: [] as string[] };
  return {
    legalName: row.legalName,
    tradeName: row.tradeName,
    cin: row.cin,
    addressLines: [row.addressLine1, row.addressLine2, `${row.city} ${row.pincode}`].filter(
      (line): line is string => Boolean(line),
    ),
  };
}

/**
 * The form as it would print, with the data as it stands, for the candidate to read before signing.
 * The HTML goes to a sandboxed frame; nothing is stored.
 */
export async function previewForm(access: CaseAccess, kind: FormKind): Promise<{ html: string }> {
  const { data } = await currentFormData(access, kind);
  const trusted = trustedSession(access.s);
  const { template, version } = await getPublishedVersion(trusted, FORM_TEMPLATES[kind]);
  const entity = await entityLetter(access.s.tx, orgOf(access), access.row.legalEntityId);
  const merged = mergeTemplate(
    { subject: version.subject, bodyHtml: version.bodyHtml, fields: parseFields(version.fields) },
    data,
    {
      reveal: true,
      system: {
        letterNumber: 'PREVIEW',
        issueDate: '',
        entityName: ('tradeName' in entity && entity.tradeName) || entity.legalName,
      },
    },
  );
  const html = buildDocumentHtml({
    title: template.name,
    bodyHtml: merged.bodyHtml,
    entity,
    letterNumber: 'PREVIEW',
    fontCss: '',
  });
  const { confirmedForms } = await loadSettings(access.s.tx, orgOf(access));
  return { html: confirmedForms.includes(kind) ? html : withDraftNotice(html) };
}

export interface SignFormInput {
  method: 'typed' | 'drawn';
  typedName?: string | null | undefined;
  drawnPng?: string | null | undefined;
  consentAccepted: true;
}

/**
 * The candidate signs their form. Only the candidate the case belongs to can: the signer of the
 * request is the candidate and core's e-sign takes the signer from the session. On completion the
 * item is sent for checking.
 */
export async function signForm(
  access: CaseAccess,
  kind: FormKind,
  input: SignFormInput,
  deps: DocumentDeps = {},
): Promise<{ signedAt: string }> {
  if (access.via !== 'candidate') throw new ConflictError('errors.onboarding.candidateSigns');
  const form = await latestForm(access, kind);
  if (!form) throw new NotFoundError();
  const status = await formStatus(access, kind);
  if (status.stale) throw new ConflictError('errors.onboarding.formStale');
  if (form.signState !== 'unsigned') throw new ConflictError('errors.onboarding.alreadySigned');
  if (form.renderState !== 'ready' || !form.signingRequestId)
    throw new ConflictError('errors.onboarding.formNotReady');
  const signed = await signDocument(
    access.s,
    {
      requestId: form.signingRequestId,
      method: input.method,
      ...(input.typedName ? { typedName: input.typedName } : {}),
      ...(input.drawnPng
        ? { drawnPng: Uint8Array.from(Buffer.from(input.drawnPng, 'base64')) }
        : {}),
      consentAccepted: true,
    },
    deps,
  );
  if (!signed.completed) throw new ConflictError('errors.onboarding.formNotReady');
  const now = new Date();
  await access.s.tx
    .update(onboardingForms)
    .set({ signState: 'signed', signedAt: now })
    .where(eq(onboardingForms.id, form.id));
  await addEvent(access.s, {
    caseId: access.row.id,
    itemId: form.itemId,
    kind: 'form_signed',
    detail: { kind, method: input.method },
  });
  await access.s.audit({
    action: 'onboarding.form.sign',
    entityType: AUDIT.form,
    entityId: form.itemId,
    metadata: { caseId: access.row.id, kind, method: input.method },
  });
  await submitSection(access, FORM_ITEM_KEYS[kind]);
  return { signedAt: now.toISOString() };
}

/**
 * HR records that the form was signed on paper and filed (the scan was uploaded against the form's
 * item first). The entry is marked as entered by HR, so it needs a different person to accept it.
 */
export async function recordPaperForm(access: CaseAccess, kind: FormKind): Promise<void> {
  if (access.via !== 'hr') throw new ConflictError('errors.onboarding.hrRecords');
  await assertSignatureMethodAccepted(access.s, 'paper');
  const itemKey = FORM_ITEM_KEYS[kind];
  const problems = await dataProblems(access, kind);
  if (problems.length > 0) throw new IncompleteError(problems);
  const files = await listItemDocuments(access, itemKey);
  const current = files[0];
  if (!current) throw new ConflictError('errors.onboarding.noPaperForm');
  const item = await getItem(access, itemKey, true);
  if (item.status === 'accepted') throw new ConflictError('errors.onboarding.itemLocked');
  if (item.status === 'not_started' || item.status === 'rejected' || item.status === 'submitted')
    await markSaved(access, itemKey);
  const { data, hash } = await currentFormData(access, kind);
  const earlier = await latestForm(access, kind);
  if (earlier) await supersedeForm(access, earlier, 'Replaced by a form signed on paper.');
  const now = new Date();
  await access.s.tx.insert(onboardingForms).values({
    orgId: orgOf(access),
    caseId: access.row.id,
    itemId: item.id,
    kind,
    dataHash: hash,
    dataEnc: await getFieldCipher().encrypt(JSON.stringify(data), {
      orgId: orgOf(access),
      purpose: FORM_DATA_PURPOSE,
    }),
    renderState: 'ready',
    documentId: current.documentId,
    signState: 'paper',
    signedAt: now,
    paperRecordedBy: access.userId,
  });
  await addEvent(access.s, {
    caseId: access.row.id,
    itemId: item.id,
    kind: 'form_signed_on_paper',
    detail: { kind },
  });
  await access.s.audit({
    action: 'onboarding.form.paper',
    entityType: AUDIT.form,
    entityId: item.id,
    metadata: { caseId: access.row.id, kind, recordedBy: access.userId },
  });
  await submitSection(access, itemKey);
}

/** A short-lived link to the form's PDF (signed once signed). Candidate or staff with document access. */
export async function formLink(
  access: CaseAccess,
  kind: FormKind,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const form = await latestForm(access, kind);
  if (!form || !form.documentId) throw new NotFoundError();
  if (form.signingRequestId && form.signState === 'signed') {
    // The signed copy, with the evidence page.
    return requestSigningDownload(access.writer, form.signingRequestId, deps);
  }
  const result = await requestDownload(access.writer, form.documentId, {}, deps);
  return { url: result.url, fileName: result.fileName };
}

// ---------------------------------------------------------------------------- the worker's part

export interface FormDeps extends Pick<DocumentDeps, 'store' | 'scanner'> {
  renderer: PdfRenderer;
  now?: () => Date;
}

/** Attempts before a form is given up on (a mechanic, not a policy). */
export const FORM_MAX_ATTEMPTS = 3;
export type FormOutcome = 'ready' | 'failed' | 'retry' | 'skipped';

/** Makes the PDF of one form and opens its signing request. Safe to call twice: the claim is atomic. */
export async function processForm(
  db: Database,
  formId: string,
  deps: FormDeps,
): Promise<FormOutcome> {
  const [claimed] = await db
    .update(onboardingForms)
    .set({ renderState: 'rendering', renderAttempts: sql`${onboardingForms.renderAttempts} + 1` })
    .where(and(eq(onboardingForms.id, formId), eq(onboardingForms.renderState, 'queued')))
    .returning();
  if (!claimed) return 'skipped';
  const orgId = claimed.orgId;
  try {
    await withScope(db, systemActor(orgId), async (s) => {
      const [row] = await s.tx
        .select()
        .from(onboardingCases)
        .where(eq(onboardingCases.id, claimed.caseId));
      if (!row || !row.legalEntityId) throw new NotFoundError('errors.onboarding.noLegalEntity');
      // Nothing is asked to be signed on a case that was cancelled while the page waited.
      if (row.status === 'cancelled') {
        await s.tx
          .update(onboardingForms)
          .set({ renderState: 'failed', superseded: true })
          .where(eq(onboardingForms.id, claimed.id));
        return;
      }
      const data = JSON.parse(
        await getFieldCipher().decrypt(claimed.dataEnc, { orgId, purpose: FORM_DATA_PURPOSE }),
      ) as MergeData;
      const settings = await loadSettings(s.tx, orgId);
      // Until the lawyer has confirmed this layout, the page says it is a draft.
      const renderer = settings.confirmedForms.includes(claimed.kind)
        ? deps.renderer
        : {
            fontCss: deps.renderer.fontCss,
            render: (input: Parameters<typeof deps.renderer.render>[0]) =>
              deps.renderer.render({ ...input, html: withDraftNotice(input.html) }),
          };
      const generated = await generateDocument(
        s,
        {
          templateKey: FORM_TEMPLATES[claimed.kind as FormKind],
          data,
          legalEntityId: row.legalEntityId,
          departmentId: row.departmentId,
          ownerEntityType: CASE_OWNER_TYPE,
          ownerEntityId: row.id,
          subjectUserId: row.candidateUserId,
          title: FORM_TITLES[claimed.kind as FormKind],
          documentTypeKey: DOCUMENT_TYPES.generatedForm,
          issueDate: await orgToday(s.tx, orgId, (deps.now ?? (() => new Date()))()),
          revealSensitive: true,
        },
        { ...deps, renderer },
      );
      const expiresAt = new Date(
        Date.parse(`${row.joiningDate}T00:00:00Z`) + (settings.toFollowDays + 1) * 86_400_000,
      );
      const now = (deps.now ?? (() => new Date()))();
      const request = await createSigningRequest(
        s,
        {
          documentId: generated.documentId,
          signers: [{ userId: row.candidateUserId!, roleLabel: 'Employee' }],
          expiresAt: expiresAt > now ? expiresAt : new Date(now.getTime() + 7 * 86_400_000),
          title: FORM_TITLES[claimed.kind as FormKind],
        },
        deps,
      );
      await s.tx
        .update(onboardingForms)
        .set({
          renderState: 'ready',
          documentId: generated.documentId,
          signingRequestId: request.id,
        })
        .where(eq(onboardingForms.id, claimed.id));
      await addEvent(s, {
        caseId: row.id,
        itemId: claimed.itemId,
        kind: 'form_ready',
        actorKind: 'system',
        detail: { kind: claimed.kind },
      });
    });
    return 'ready';
  } catch (error) {
    const giveUp = error instanceof DomainError || claimed.renderAttempts >= FORM_MAX_ATTEMPTS;
    await db
      .update(onboardingForms)
      .set({ renderState: giveUp ? 'failed' : 'queued' })
      .where(eq(onboardingForms.id, claimed.id));
    // The class of failure only: the data holds personal details.
    console.warn(`[onboarding] form ${claimed.id} failed: ${(error as Error).name}`);
    return giveUp ? 'failed' : 'retry';
  }
}

/** Makes every queued form, oldest first. Forms stuck "rendering" (a crashed worker) are retried. */
export async function runFormSweep(
  db: Database,
  deps: FormDeps,
  options: { limit?: number } = {},
): Promise<{ ready: number; failed: number }> {
  const limit = options.limit ?? 20;
  const now = (deps.now ?? (() => new Date()))();
  const stale = new Date(now.getTime() - 10 * 60 * 1000);
  await db
    .update(onboardingForms)
    .set({ renderState: 'queued' })
    .where(and(eq(onboardingForms.renderState, 'rendering'), lt(onboardingForms.updatedAt, stale)));
  const result = { ready: 0, failed: 0 };
  const queued = await db
    .select({ id: onboardingForms.id })
    .from(onboardingForms)
    .where(and(eq(onboardingForms.renderState, 'queued'), eq(onboardingForms.superseded, false)))
    .orderBy(asc(onboardingForms.updatedAt))
    .limit(limit);
  for (const { id } of queued) {
    const outcome = await processForm(db, id, deps);
    if (outcome === 'ready') result.ready += 1;
    if (outcome === 'failed') result.failed += 1;
  }
  // Nobody who has lost a part is left holding a page to sign.
  const parts = await releaseLostParts(db);
  // The same pass makes the pages of the company's own joining forms.
  const kit = await runKitSweep(db, deps, { limit });
  return { ready: result.ready + kit.ready, failed: result.failed + kit.failed + parts.failed };
}
