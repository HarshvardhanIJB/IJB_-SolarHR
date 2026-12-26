import { and, asc, eq, inArray } from '@solarhr/db/orm';
import {
  documentTypes,
  documentUploadIntents,
  legalEntities,
  onboardingKitAnswers,
  onboardingKitRenders,
  onboardingItems,
  onboardingKitStates,
  roleAssignments,
  rolePermissions,
  users,
  type KitParty,
} from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  hasPermission,
  NotFoundError,
  ValidationError,
} from '@solarhr/core';
import {
  completeUpload,
  requestDownload,
  requestUpload,
  dropPendingUpload,
} from '@solarhr/core/documents';
import type { DocumentDeps } from '@solarhr/core/documents';
import {
  assertSignatureMethodAccepted,
  cancelSigningRequest,
  signDocument,
} from '@solarhr/core/esign';
import { getObjectStore } from '@solarhr/core/storage';
import { AUDIT, CASE_OWNER_TYPE, DOCUMENT_TYPES, onboardingPermissions as p } from '../permissions';
import {
  delegated,
  onboardingCasesResource,
  sessionToday,
  trustedSession,
  type CaseAccess,
} from '../context';
import type { SignFormInput } from '../forms-service';
import { IncompleteError, markSaved } from '../items';
import { dataProblems } from '../sections-forms';
import { submitSection } from '../sections';
import { kitFormFor, refreshKitSections } from './statutory';
import { notifySigners, notifyWitness } from './notices';
import {
  answerInfo,
  ownKey,
  sealedAs,
  type AnswerInfo,
  type PrintableInFull,
  type Sealing,
} from './answers';
import { KIT_ANSWERS_PURPOSE, readOwnAnswers } from './data';
import {
  type AnswerDef,
  signatureSlots,
  type Block,
  type FormDefinition,
  type KitDefinition,
  type Party,
} from './model';
import { loadKit } from './definitions';
import { shapeKinds } from './shapes';
import { loadCaseKit, type CaseKit, type FormStanding } from './load';
import { changedSince, fingerprintOf, printedOf, shortFingerprint } from './printed';
import {
  blockRefs,
  partBlocks,
  renderKitHtml,
  renderPartHtml,
  type Branding,
  type IndexEntry,
  type KitData,
  type RenderContext,
  type RenderForm,
  type SignatureMark,
} from './render';
import type {
  KitChecklistRowView,
  KitFormView,
  KitQuestion,
  KitSlotView,
  KitView,
  KitViewOrNone,
} from './views';

/*
 * What can be done with a case's kit once the caller's way into the case is known (`CaseAccess`, or
 * a party's own check in `parties.ts`): read it, answer the company's questions, have a page made
 * for printing or signing, sign it, file a scan, and HR's verification. Permission and ownership are
 * checked by the callers in `entry.ts`; nothing here trusts a case or a party named by a client.
 */

export const KIT_PURPOSE_HTML = 'onboarding_kit_renders.html';
/** The worker puts its offline fonts here: the web process never loads them. */
export const FONT_PLACEHOLDER = '/*kit-fonts*/';

const orgOf = (access: CaseAccess) => access.s.actor.orgId;

// ------------------------------------------------------------------------------------ drawing

async function branding(access: CaseAccess, deps: DocumentDeps): Promise<Branding> {
  const [row] = access.row.legalEntityId
    ? await access.s.tx
        .select()
        .from(legalEntities)
        .where(
          and(
            eq(legalEntities.orgId, orgOf(access)),
            eq(legalEntities.id, access.row.legalEntityId),
          ),
        )
    : [];
  if (!row) throw new ConflictError('errors.onboarding.noLegalEntity');
  return brandingOf(row, deps);
}

/** A company's name, address, logo and letterhead as a page prints them. */
export async function brandingOf(
  row: typeof legalEntities.$inferSelect,
  deps: DocumentDeps,
): Promise<Branding> {
  const image = async (key: string | null) => {
    if (!key) return null;
    const bytes = await (deps.store ?? getObjectStore()).get(key).catch(() => null);
    if (!bytes) return null;
    const type = bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : null;
    return type ? `data:${type};base64,${bytes.toString('base64')}` : null;
  };
  return {
    entity: {
      legalName: row.legalName,
      tradeName: row.tradeName,
      cin: row.cin,
      addressLines: [row.addressLine1, row.addressLine2, `${row.city} ${row.pincode}`].filter(
        (line): line is string => Boolean(line),
      ),
    },
    logoDataUri: await image(row.logoFileKey),
    letterheadDataUri: await image(row.letterheadFileKey),
  };
}

const marksOf = (standing: FormStanding): Record<string, SignatureMark | undefined> =>
  Object.fromEntries(standing.slots.map((s) => [s.slot.id, s.mark]));

/**
 * What each sealed value takes to be seen in full: the rights that already guard it (the people
 * module's identifier and bank reads with their reveal right; the tax section's salary reveal).
 */
const identifier = (kind: 'aadhaar' | 'pan' | 'uan' | 'esic') => [
  'people.identifier.read',
  `sensitive.${kind}.reveal`,
];
const REVEAL: Record<PrintableInFull, readonly string[]> = {
  'identity.aadhaar': identifier('aadhaar'),
  'identity.pan': identifier('pan'),
  'identity.uan': identifier('uan'),
  'identity.esic': identifier('esic'),
  // An earlier provident fund account is an account under the member's universal number.
  'pf.previousAccount': identifier('uan'),
  'bank.account': ['people.bank.read', 'sensitive.bank_account.reveal'],
  'tax.previousIncome': ['sensitive.salary.reveal'],
  'tax.previousTaxDeducted': ['sensitive.salary.reveal'],
  'tax.heads': ['sensitive.salary.reveal'],
};

const NONE: ReadonlySet<string> = new Set();

/** The rights that guard a company's own sealed answer: those of the built-in values of its kind. */
const OF_KIND: Record<Sealing, readonly string[]> = {
  amount: ['sensitive.salary.reveal'],
  pan: identifier('pan'),
  aadhaar: identifier('aadhaar'),
  bank_account: ['people.bank.read', 'sensitive.bank_account.reveal'],
};

/**
 * What a sealed value takes to be seen; nothing for one the kit no longer describes. A company
 * question sealed for what was written in it takes what every number found there takes; if the case
 * no longer holds such a number, what any of them would.
 */
function rightsFor(
  ref: string,
  answers: readonly AnswerDef[],
  written: readonly string[],
): readonly string[] | undefined {
  const own = ownKey(ref);
  if (own === null) return REVEAL[ref as PrintableInFull];
  const def = answers.find((a) => a.key === own);
  if (!def) return undefined;
  const named = sealedAs(def);
  if (named) return OF_KIND[named];
  const found = written.flatMap((value) => shapeKinds(def, value));
  const kinds = found.length > 0 ? found : (['pan', 'aadhaar', 'bank_account'] as const);
  return [...new Set(kinds.flatMap((kind) => OF_KIND[kind]))];
}

/**
 * Of these sealed values, the ones the caller may have in full: the joiner their own; staff only
 * with every right that guards the value, for this case's department and company.
 */
async function mayReveal(
  access: CaseAccess,
  refs: Iterable<string>,
  answers: readonly AnswerDef[],
  values: Readonly<Record<string, string | null | undefined>>,
): Promise<Set<string>> {
  const out = new Set<string>();
  for (const ref of refs) {
    if (access.via === 'candidate') {
      out.add(ref);
      continue;
    }
    const written = Object.entries(values).flatMap(([key, value]) =>
      value && (key === ref || key.startsWith(`${ref}#`)) ? [value] : [],
    );
    const needed = rightsFor(ref, answers, written);
    if (!needed) continue;
    let all = true;
    for (const permission of needed) {
      all &&=
        hasPermission(access.s.actor, permission) &&
        (await access.s.allows(onboardingCasesResource, permission, access.row));
    }
    if (all) out.add(ref);
  }
  return out;
}

const renderForm = (
  kit: CaseKit,
  standing: FormStanding,
  inFull: ReadonlySet<string> = NONE,
): RenderForm => ({
  form: standing.form,
  data: kit.data,
  marks: marksOf(standing),
  checklist: standing.checklist,
  inFull,
  stamp: shortFingerprint(standing.fingerprint),
  referenceOnly: [...standing.inFull].some((ref) => !inFull.has(ref)),
});

const done = (standing: FormStanding) =>
  standing.status === 'complete' || standing.status === 'verified';

const indexOf = (kit: CaseKit): IndexEntry[] =>
  kit.standings.map((s) => ({
    code: s.form.code,
    title: s.form.title,
    applicability: s.form.applicability,
    applies: s.applies,
    done: done(s),
  }));

async function context(
  access: CaseAccess,
  kit: CaseKit,
  deps: DocumentDeps,
): Promise<RenderContext> {
  return {
    kit: kit.kit,
    branding: await branding(access, deps),
    fontCss: FONT_PLACEHOLDER,
  };
}

function standingOf(kit: CaseKit, code: string): FormStanding {
  const standing = kit.standings.find((s) => s.form.code === code);
  if (!standing || standing.applies === 'not') throw new NotFoundError();
  return standing;
}

async function mustKit(access: CaseAccess): Promise<CaseKit> {
  const kit = await loadCaseKit(access);
  if (!kit) throw new NotFoundError();
  return kit;
}

// ------------------------------------------------------------------------------------ questions

const rowLabel = (fields: Record<string, string | null>) =>
  fields.name ?? fields.employer ?? fields.qualification ?? fields.item ?? fields.head ?? '';

/** The company's questions a party answers, across the forms given, each asked once. */
export function questionsFor(
  kit: KitDefinition,
  data: KitData,
  forms: readonly Pick<FormDefinition, 'blocks'>[],
  party: Party,
  values: Record<string, string>,
): KitQuestion[] {
  const tables = forms.flatMap((f) =>
    f.blocks.filter((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table'),
  );
  const refs = [...new Set(forms.flatMap((f) => f.blocks.flatMap(blockRefs)))];
  const out: KitQuestion[] = [];
  // An office signer answers line by line without being told whose lines they are.
  const namesRows = party === 'joiner' || party === 'hr';
  for (const ref of refs) {
    const key = ownKey(ref);
    const def = key === null ? undefined : kit.answers.find((a) => a.key === key);
    if (!def || def.by !== party) continue;
    let rows: KitQuestion['rows'] = null;
    if (def.perRow) {
      const found = new Map<string, string>();
      for (const table of tables) {
        if (!table.columns.some((c) => c.answer === ref)) continue;
        if (table.rows?.length) {
          for (const row of table.rows) found.set(row.key, row.cells?.find(Boolean) ?? row.key);
        } else {
          for (const row of data.rows[table.source ?? ''] ?? []) {
            found.set(row.key, namesRows ? rowLabel(row.fields) : '');
          }
        }
      }
      rows = [...found].map(([rowKey, label]) => ({
        key: rowKey,
        label,
        value: values[`${ref}#${rowKey}`] ?? null,
      }));
    }
    out.push({
      ref,
      label: def.label,
      type: def.type,
      options: def.options ?? [],
      required: def.required ?? false,
      hint: def.hint ?? null,
      value: def.perRow ? null : (values[ref] ?? null),
      rows,
    });
  }
  return out;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function cleanValue(info: AnswerInfo, raw: string): string {
  const value = raw.trim();
  const bad = () => new ValidationError('errors.onboarding.kit.badValue', info.label);
  switch (info.type) {
    case 'date':
      if (!DATE.test(value) || Number.isNaN(Date.parse(value))) throw bad();
      return value;
    case 'yesno':
      if (value !== 'yes' && value !== 'no') throw bad();
      return value;
    case 'choice':
      if (!info.options.some((o) => o.value === value)) throw bad();
      return value;
    case 'money':
      if (!/^\d{1,15}$/.test(value)) throw bad();
      return value;
    case 'number':
      if (!/^\d{1,12}$/.test(value)) throw bad();
      return value;
    case 'phone':
      if (!/^\+?[\d -]{6,20}$/.test(value)) throw bad();
      return value;
    default:
      if (value.length > (info.type === 'multiline' ? 2000 : 500)) throw bad();
      return value;
  }
}

/**
 * Writes one party's answers to the company's questions. Only that party's own questions can be
 * named; an empty value clears one. The audit line names the questions, never what was answered.
 */
export async function saveAnswers(
  access: CaseAccess,
  party: Party,
  input: Record<string, string | null>,
  allowed?: ReadonlySet<string>,
): Promise<void> {
  stillOpen(access);
  const kit = await mustKit(access);
  if (access.row.status === 'cancelled') throw new NotFoundError();
  const orgId = orgOf(access);
  const values = (await readOwnAnswers(access, [party]))[party] ?? {};
  for (const [name, raw] of Object.entries(input)) {
    const [ref, rowKey] = name.split('#', 2) as [string, string | undefined];
    const info = answerInfo(ref, kit.kit.answers);
    if (!info || ownKey(ref) === null || info.by !== party || (allowed && !allowed.has(ref)))
      throw new ValidationError('errors.onboarding.kit.notYourQuestion', ref);
    if (info.perRow !== (rowKey !== undefined) || (rowKey?.length ?? 0) > 400)
      throw new ValidationError('errors.onboarding.kit.badValue', info.label);
    if (raw === null || raw.trim() === '') delete values[name];
    else values[name] = cleanValue(info, raw);
  }
  const valuesEnc = await getFieldCipher().encrypt(JSON.stringify(values), {
    orgId,
    purpose: KIT_ANSWERS_PURPOSE,
  });
  await access.s.tx
    .insert(onboardingKitAnswers)
    .values({
      orgId,
      caseId: access.row.id,
      party,
      valuesEnc,
      createdBy: access.userId,
      updatedBy: access.userId,
    })
    .onConflictDoUpdate({
      target: [onboardingKitAnswers.caseId, onboardingKitAnswers.party],
      set: { valuesEnc, updatedBy: access.userId, updatedAt: new Date() },
    });
  await access.s.audit({
    action: 'onboarding.kit.answers.save',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { party, questions: Object.keys(input).map((k) => k.split('#')[0]) },
  });
  await refreshKitSections(access);
}

// ------------------------------------------------------------------------------------ reading

export function slotView(standing: FormStanding, viewer: string): KitSlotView[] {
  return standing.slots
    .filter((s) => s.due)
    .map((s) => ({
      id: s.slot.id,
      party: s.slot.party,
      title: s.slot.title,
      how: s.slot.how,
      state: s.state,
      signedBy: s.signedBy?.name ?? null,
      signedOn: s.signedBy?.on ?? null,
      changed: s.changed,
      returnLine: Boolean(s.slot.atExit),
      renderId: s.state === 'ready' && s.render?.signerUserId === viewer ? s.render.id : null,
    }));
}

function checklistView(standing: FormStanding): KitChecklistRowView[] {
  return standing.form.blocks.flatMap((block) =>
    block.kind === 'checklist'
      ? block.rows.map((row) => {
          const state = standing.checklist[row.key]!;
          return {
            key: row.key,
            description: row.description,
            requirement: row.requirement,
            applies: state.applies,
            submitted: state.submitted,
            verified: state.verified,
            remarks: state.remarks,
            manual: !row.document,
          };
        })
      : [],
  );
}

function formView(
  standing: FormStanding,
  viewer: CaseAccess,
  revealable: ReadonlySet<string>,
): KitFormView {
  return {
    code: standing.form.code,
    title: standing.form.title,
    revision: standing.form.revision ?? null,
    applicability: standing.form.applicability,
    applies: standing.applies,
    status: standing.status,
    missing: standing.missing,
    slots: slotView(standing, viewer.userId),
    checklist: checklistView(standing),
    verified: standing.verified,
    fingerprint: shortFingerprint(standing.fingerprint),
    seal: viewer.via === 'hr' ? standing.seal : '',
    copyClosed: standing.slots.some(
      (x) => x.mark && x.render?.inFull.some((ref) => !revealable.has(ref)),
    ),
    witnesses: viewer.via === 'hr' ? (standing.state?.witnesses ?? {}) : {},
    hasScan: standing.slots.some((s) => s.render?.purpose === 'paper'),
  };
}

/** The kit as one party (the joiner, or HR) sees it. */
/** Of each form's newest print, those that ran over: a later print that fits takes it off. */
function overrunsOf(renders: CaseKit['renders']): KitView['overruns'] {
  const newest = new Map<string, { code: string; pages: number; stated: number }>();
  // Oldest first, so the last word on a form is its newest print.
  for (const render of renders) {
    for (const count of render.pageCounts ?? []) newest.set(count.code, count);
  }
  return [...newest.values()]
    .filter((count) => count.pages > count.stated)
    .sort((a, b) => a.code.localeCompare(b.code));
}

export async function kitView(access: CaseAccess, party: 'joiner' | 'hr'): Promise<KitViewOrNone> {
  const kit = await loadCaseKit(access);
  if (!kit) return { configured: false };
  const applicable = kit.standings.filter((s) => s.applies !== 'not');
  const own = (await readOwnAnswers(access, [party]))[party] ?? {};
  const prints = kit.renders
    .filter((r) => r.purpose === 'print' && r.requestedBy === access.userId)
    .reverse()
    .slice(0, 5);
  const revealable = await mayReveal(
    access,
    new Set(kit.renders.flatMap((r) => r.inFull)),
    kit.kit.answers,
    kit.data.values,
  );
  const view: KitView = {
    configured: true,
    caseId: access.row.id,
    joinerName: kit.data.values['person.fullName'] ?? '',
    joiningDate: access.row.joiningDate,
    forms: kit.standings.map((s) => formView(s, access, revealable)),
    questions: questionsFor(
      kit.kit,
      kit.data,
      [{ blocks: kit.kit.cover.blocks }, ...applicable.map((s) => s.form)],
      party,
      own,
    ),
    prints: prints.map((r) => ({
      renderId: r.id,
      formCode: r.formCode,
      purpose: 'print',
      state: r.renderState as KitView['prints'][number]['state'],
      createdAt: r.createdAt.toISOString(),
    })),
    progress: { done: applicable.filter(done).length, total: applicable.length },
    overruns: party === 'hr' ? overrunsOf(kit.renders) : [],
  };
  return view;
}

/** A form (or the cover and the whole kit) as it would print, with every number masked. */
export async function previewKit(
  access: CaseAccess,
  code: string | null,
  deps: DocumentDeps = {},
): Promise<{ html: string }> {
  const kit = await mustKit(access);
  const standings =
    code === null ? kit.standings.filter((s) => s.applies !== 'not') : [standingOf(kit, code)];
  const ctx = await context(access, kit, deps);
  const html = renderKitHtml(ctx, {
    title: code ?? kit.kit.cover.title,
    cover: code === null ? { data: kit.data, index: indexOf(kit) } : undefined,
    forms: standings.map((s) => renderForm(kit, s)),
  });
  return { html: html.replace(FONT_PLACEHOLDER, '') };
}

// ------------------------------------------------------------------------------------ printing

const sealHtml = (access: CaseAccess, html: string) =>
  getFieldCipher().encrypt(html, { orgId: orgOf(access), purpose: KIT_PURPOSE_HTML });

/**
 * Queues the PDF of one form, or of the whole kit (cover, index and every form that applies) with
 * page numbers running through it. An identity number prints in full where the form was approved to
 * and this caller may see it; the audit line names them.
 */
export async function requestPrint(
  access: CaseAccess,
  code: string | null,
  deps: DocumentDeps = {},
): Promise<{ renderId: string }> {
  stillOpen(access);
  const kit = await mustKit(access);
  const standings =
    code === null ? kit.standings.filter((s) => s.applies !== 'not') : [standingOf(kit, code)];
  const allowed = await mayReveal(
    access,
    new Set(standings.flatMap((s) => [...s.inFull])),
    kit.kit.answers,
    kit.data.values,
  );
  const fullOf = (s: FormStanding) => new Set([...s.inFull].filter((ref) => allowed.has(ref)));
  const ctx = await context(access, kit, deps);
  const title = code === null ? kit.kit.cover.title : `${code} ${standings[0]!.form.title}`;
  const html = renderKitHtml(ctx, {
    title,
    cover: code === null ? { data: kit.data, index: indexOf(kit) } : undefined,
    forms: standings.map((s) => renderForm(kit, s, fullOf(s))),
  });
  const inFull = [...new Set(standings.flatMap((s) => [...fullOf(s)]))].sort();
  const [row] = await access.s.tx
    .insert(onboardingKitRenders)
    .values({
      orgId: orgOf(access),
      caseId: access.row.id,
      formCode: code,
      purpose: 'print',
      dataHash: '',
      inFull,
      title,
      footer: kit.kit.footer,
      htmlEnc: await sealHtml(access, html),
      requestedBy: access.userId,
    })
    .returning({ id: onboardingKitRenders.id });
  await access.s.audit({
    action: 'onboarding.kit.print',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: code ?? 'all', renderId: row!.id, inFull },
  });
  return { renderId: row!.id };
}

export type KitFile =
  { state: 'ready'; url: string; fileName: string } | { state: 'making' | 'failed' };

/** The PDF of a render, when it is made. The caller has checked who may open this render. */
export async function renderFile(
  access: CaseAccess,
  render: typeof onboardingKitRenders.$inferSelect,
  deps: DocumentDeps = {},
): Promise<KitFile> {
  if (render.renderState === 'failed') return { state: 'failed' };
  if (render.renderState !== 'ready' || !render.documentId) return { state: 'making' };
  let reader = access.writer;
  if (render.inFull.length > 0) {
    // The store holds the file under a right no role has: it is opened here, after this check.
    const defined = await loadKit(access.s.tx, orgOf(access), await sessionToday(access.s));
    // A signer's own sheet shows in full only what that signer entered themself.
    const theirSheet =
      render.purpose === 'sign' &&
      render.party !== 'joiner' &&
      render.signerUserId === access.userId;
    const allowed = theirSheet
      ? new Set(render.inFull)
      : await mayReveal(
          access,
          render.inFull,
          defined?.kit.answers ?? [],
          Object.assign({}, ...Object.values(await readOwnAnswers(access))) as Record<
            string,
            string
          >,
        );
    if (allowed.size !== render.inFull.length) throw new AccessDeniedError();
    reader = delegated(access.writer, [p['onboarding.identity_form.file_access']]);
    await access.s.audit({
      action: 'onboarding.kit.file.open_in_full',
      entityType: AUDIT.case,
      entityId: access.row.id,
      metadata: { renderId: render.id, form: render.formCode, inFull: render.inFull },
    });
  }
  const result = await requestDownload(reader, render.documentId, {}, deps);
  return { state: 'ready', url: result.url, fileName: result.fileName };
}

export async function renderOfCase(access: CaseAccess, renderId: string) {
  const [row] = await access.s.tx
    .select()
    .from(onboardingKitRenders)
    .where(
      and(eq(onboardingKitRenders.id, renderId), eq(onboardingKitRenders.caseId, access.row.id)),
    );
  if (!row) throw new NotFoundError();
  return row;
}

// ------------------------------------------------------------------------------------ signing

/** Marks earlier pages of a signature box as replaced and takes back their open signing requests. */
async function supersede(
  access: CaseAccess,
  rows: readonly (typeof onboardingKitRenders.$inferSelect)[],
  reason: string,
): Promise<void> {
  for (const row of rows) {
    await access.s.tx
      .update(onboardingKitRenders)
      .set({ superseded: true })
      .where(eq(onboardingKitRenders.id, row.id));
    if (row.signingRequestId && row.signState === 'unsigned') {
      try {
        await cancelSigningRequest(trustedSession(access.s), {
          requestId: row.signingRequestId,
          reason,
        });
      } catch {
        // Already closed (signed, expired or cancelled): nothing to cancel.
      }
    }
  }
}

/** The sealed answers this signer gave on their own part of a form. */
function enteredSealed(kit: CaseKit, form: FormDefinition, party: Party, atExit: boolean) {
  const refs = partBlocks(form, party, kit.kit.answers, atExit).flatMap((b) => blockRefs(b));
  return [...new Set(refs)]
    .filter((ref) => {
      const info = answerInfo(ref, kit.kit.answers);
      if (info?.by !== party) return false;
      return Object.keys(kit.data.masked).some((key) => key === ref || key.startsWith(`${ref}#`));
    })
    .sort();
}

/**
 * Makes the page one signature box is signed on. The joiner signs the whole form; an office signer
 * or a witness signs their own part. A page already waiting on the same answers is kept.
 */
export async function prepareSignature(
  access: CaseAccess,
  code: string,
  slotId: string,
  signerUserId: string,
  deps: DocumentDeps = {},
): Promise<{ renderId: string }> {
  const kit = await mustKit(access);
  const standing = standingOf(kit, code);
  stillOpen(access);
  const slot = standing.slots.find((s) => s.slot.id === slotId);
  if (!slot) throw new NotFoundError();
  if (!slot.due) throw new ConflictError('errors.onboarding.kit.notLeaving');
  if (slot.slot.how === 'paper') throw new ConflictError('errors.onboarding.kit.paperOnly');
  if (slot.state === 'signed' || slot.state === 'paper')
    throw new ConflictError('errors.onboarding.alreadySigned');
  const party = slot.slot.party;
  const atExit = Boolean(slot.slot.atExit);
  if (party !== 'witness' && !atExit && standing.missing.some((m) => m.by === party))
    throw new ConflictError('errors.onboarding.kit.incomplete');
  if (party === 'witness' && !standing.slots.some((s) => s.slot.party === 'joiner' && s.mark))
    throw new ConflictError('errors.onboarding.kit.joinerFirst');
  // A statutory form is made only from data its own section accepts (shares that total, a guardian).
  if (party === 'joiner' && standing.form.standsFor) {
    const problems = await dataProblems(access, standing.form.standsFor);
    if (problems.length > 0) throw new IncompleteError(problems);
  }
  const printed = printedOf(kit, kit.data, standing.form, party, atExit);
  const dataHash = fingerprintOf(printed);
  // An office signer sees what they entered themself, so their sheet is held as closely.
  const inFull =
    party === 'joiner'
      ? [...standing.inFull].sort()
      : enteredSealed(kit, standing.form, party, atExit);
  const earlier = kit.renders.filter(
    (r) => r.formCode === code && r.purpose === 'sign' && r.slot === slotId,
  );
  // A page already waiting for this person, on the same answers and the same approval, is kept.
  const waiting =
    (slot.state === 'ready' || slot.state === 'preparing') &&
    slot.render?.purpose === 'sign' &&
    slot.render.signerUserId === signerUserId &&
    slot.render.inFull.join() === inFull.join()
      ? slot.render
      : null;
  if (waiting) return { renderId: waiting.id };
  await supersede(access, earlier, 'The details changed before the form was signed.');

  const stamp = shortFingerprint(dataHash);
  const joinerSlot = standing.slots.find((s) => s.slot.party === 'joiner' && s.mark);
  const ctx = await context(access, kit, deps);
  const html =
    party === 'joiner'
      ? renderKitHtml(ctx, {
          title: `${code} ${standing.form.title}`,
          forms: [{ ...renderForm(kit, standing, new Set(inFull)), stamp }],
        })
      : renderPartHtml(ctx, {
          form: standing.form,
          party,
          data: kit.data,
          marks: marksOf(standing),
          joinerReference: joinerSlot?.mark?.reference ?? null,
          stamp,
          atExit,
        });
  const [row] = await access.s.tx
    .insert(onboardingKitRenders)
    .values({
      orgId: orgOf(access),
      caseId: access.row.id,
      formCode: code,
      purpose: 'sign',
      party: party as KitParty,
      slot: slotId,
      signerUserId,
      dataHash,
      printed,
      inFull,
      title: `${code} ${standing.form.title}`,
      footer: kit.kit.footer,
      htmlEnc: await sealHtml(access, html),
      requestedBy: access.userId,
    })
    .returning({ id: onboardingKitRenders.id });
  await access.s.audit({
    action: 'onboarding.kit.sign.prepare',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: code, slot: slotId, renderId: row!.id, inFull },
  });
  return { renderId: row!.id };
}

/** Signs the page waiting for this person. The signer is the session's own user, always. */
export async function signRender(
  access: CaseAccess,
  renderId: string,
  input: SignFormInput,
  deps: DocumentDeps = {},
): Promise<{ signedAt: string; versionId: string }> {
  const render = await renderOfCase(access, renderId);
  if (render.purpose !== 'sign' || render.signerUserId !== access.userId) throw new NotFoundError();
  if (render.superseded) throw new ConflictError('errors.onboarding.formStale');
  if (render.signState !== 'unsigned') throw new ConflictError('errors.onboarding.alreadySigned');
  if (render.renderState !== 'ready' || !render.signingRequestId)
    throw new ConflictError('errors.onboarding.formNotReady');
  const kit = await mustKit(access);
  const standing = standingOf(kit, render.formCode!);
  const party = render.party as Party;
  const atExit = standing.slots.some((x) => x.slot.id === render.slot && x.slot.atExit);
  const current = printedOf(kit, kit.data, standing.form, party, atExit);
  if (changedSince(kit, render.printed, current, party, false).length > 0)
    throw new ConflictError('errors.onboarding.formStale');
  const signed = await signDocument(
    access.s,
    {
      requestId: render.signingRequestId,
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
  const [signer] = await access.s.tx
    .select({ name: users.name })
    .from(users)
    .where(eq(users.id, access.userId));
  const now = new Date();
  await access.s.tx
    .update(onboardingKitRenders)
    .set({ signState: 'signed', signedAt: now, signedName: signer?.name ?? '' })
    .where(eq(onboardingKitRenders.id, render.id));
  await access.s.audit({
    action: 'onboarding.kit.sign',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: render.formCode, slot: render.slot, renderId, method: input.method },
  });
  if (render.party === 'joiner') {
    await completeStatutory(access, standing.form);
    await notifySigners(access, [
      ...new Set(signatureSlots(standing.form).map((slot) => slot.party)),
    ]);
  }
  return { signedAt: now.toISOString(), versionId: signed.versionId };
}

// ------------------------------------------------------------------------------------ paper

/** A cancelled case is closed: nothing on it is made, signed, filed or ticked any more. */
function stillOpen(access: CaseAccess): void {
  if (access.row.status === 'cancelled')
    throw new ConflictError('errors.onboarding.kit.caseCancelled');
}

/**
 * The return line an upload is for, if it is for one alone: the line HR chose, or, once their check
 * of the joining form stands, the first that nobody has signed.
 */
function returnSlot(access: CaseAccess, standing: FormStanding, chosen?: string) {
  if (access.via !== 'hr') return null;
  const lines = standing.slots.filter((x) => x.slot.atExit && x.due);
  if (chosen) {
    const line = lines.find((x) => x.slot.id === chosen);
    if (!line) throw new NotFoundError();
    return line.slot;
  }
  if (!standing.verified) return null;
  return (lines.find((x) => !x.mark) ?? lines[0])?.slot ?? null;
}

/** HR has checked the copy on file: a new one is taken only after that tick is taken back. */
function notChecked(standing: FormStanding): void {
  if (standing.verified) throw new ConflictError('errors.onboarding.kit.verifiedCopy');
}

const scanType = (standing: FormStanding) =>
  // A scan of a form that carries numbers in full is as closely held as its print.
  standing.inFull.size > 0 ? DOCUMENT_TYPES.identityForm : DOCUMENT_TYPES.signedForm;

const scanTitle = (code: string) => `${code} signed on paper (the joiner’s own copy)`;

export async function requestScanUpload(
  access: CaseAccess,
  code: string,
  input: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) {
  stillOpen(access);
  // Refused before any byte is sent: a scan is a signature on paper.
  await assertSignatureMethodAccepted(access.s, 'paper');
  const standing = standingOf(await mustKit(access), code);
  if (!returnSlot(access, standing)) notChecked(standing);
  const ticket = await requestUpload(
    access.writer,
    {
      typeKey: scanType(standing),
      ownerEntityType: CASE_OWNER_TYPE,
      ownerEntityId: access.row.id,
      // A scan is the person's own file, whoever uploads it.
      subjectUserId: access.row.candidateUserId,
      legalEntityId: access.row.legalEntityId,
      departmentId: access.row.departmentId,
      title: scanTitle(code),
      fileName: input.fileName,
      mediaType: input.mediaType,
      sizeBytes: input.sizeBytes,
    },
    deps,
  );
  return { intentId: ticket.intentId, url: ticket.url, headers: ticket.headers };
}

/**
 * Files the scan of a form signed on paper. HR's scan stands for every box that may be signed in
 * ink; one the joiner files themself only for their own box and their witnesses'.
 */
export async function completeScanUpload(
  access: CaseAccess,
  code: string,
  intentId: string,
  deps: DocumentDeps = {},
  chosen?: string,
): Promise<void> {
  stillOpen(access);
  // Switched off since the ticket was given: refused, and what was sent does not stay.
  try {
    await assertSignatureMethodAccepted(access.s, 'paper');
  } catch (error) {
    await dropPendingUpload(access.writer, intentId, deps);
    throw error;
  }
  const kit = await mustKit(access);
  const standing = standingOf(kit, code);
  const line = returnSlot(access, standing, chosen);
  if (!line) notChecked(standing);
  const [intent] = await access.s.tx
    .select({
      ownerId: documentUploadIntents.ownerEntityId,
      ownerType: documentUploadIntents.ownerEntityType,
      title: documentUploadIntents.title,
      typeKey: documentTypes.key,
    })
    .from(documentUploadIntents)
    .innerJoin(documentTypes, eq(documentTypes.id, documentUploadIntents.documentTypeId))
    .where(
      and(eq(documentUploadIntents.orgId, orgOf(access)), eq(documentUploadIntents.id, intentId)),
    );
  // Only the ticket asked for this form of this case, under the type this form's scan is held as.
  if (
    !intent ||
    intent.ownerId !== access.row.id ||
    intent.ownerType !== CASE_OWNER_TYPE ||
    intent.title !== scanTitle(code) ||
    intent.typeKey !== scanType(standing)
  )
    throw new NotFoundError();
  const result = await completeUpload(access.writer, intentId, deps);
  if (result.status === 'rejected') throw new ValidationError(result.code);
  const mine = access.via === 'candidate';
  await supersede(
    access,
    kit.renders.filter(
      (r) =>
        r.formCode === code &&
        // A return line filed by itself replaces only an earlier one and its page to sign.
        (!line || r.slot === line.id) &&
        // The joiner's scan never takes back HR's scan or a page waiting for an office signer.
        (r.purpose === 'paper'
          ? !mine || r.recordedBy === access.userId
          : r.purpose === 'sign' &&
            r.signState === 'unsigned' &&
            (!mine || r.party === 'joiner' || r.party === 'witness')),
    ),
    'Replaced by a form signed on paper.',
  );
  const printed = line
    ? printedOf(kit, kit.data, standing.form, line.party, true)
    : printedOf(kit, kit.data, standing.form, 'joiner');
  await access.s.tx.insert(onboardingKitRenders).values({
    ...(line ? { slot: line.id } : {}),
    orgId: orgOf(access),
    caseId: access.row.id,
    formCode: code,
    purpose: 'paper',
    dataHash: fingerprintOf(printed),
    printed,
    inFull: [...standing.inFull].sort(),
    title: `${code} ${standing.form.title}`,
    renderState: 'ready',
    documentId: result.document.id,
    signState: 'paper',
    signedAt: new Date(),
    // Whoever signed the return line in ink is named on the sheet, not here.
    signedName: line ? '' : (kit.data.values['person.fullName'] ?? ''),
    recordedBy: access.userId,
    requestedBy: access.userId,
  });
  await access.s.audit({
    action: 'onboarding.kit.paper',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: code, documentId: result.document.id, via: access.via },
  });
  await completeStatutory(access, standing.form);
}

/** A company form that stands for a statutory declaration sends that section once signed. */
async function completeStatutory(access: CaseAccess, form: FormDefinition): Promise<void> {
  if (!form.standsFor) return;
  const company = await kitFormFor(access, form.standsFor);
  if (!company?.signed) return;
  const [item] = await access.s.tx
    .select({ status: onboardingItems.status })
    .from(onboardingItems)
    .where(and(eq(onboardingItems.caseId, access.row.id), eq(onboardingItems.key, form.standsFor)));
  if (!item || item.status === 'accepted' || item.status === 'submitted') return;
  if (item.status !== 'in_progress') await markSaved(access, form.standsFor);
  await submitSection(access, form.standsFor);
}

// ------------------------------------------------------------------------------------ HR's ticks

async function stateRow(access: CaseAccess, code: string) {
  await access.s.tx
    .insert(onboardingKitStates)
    .values({
      orgId: orgOf(access),
      caseId: access.row.id,
      formCode: code,
      createdBy: access.userId,
      updatedBy: access.userId,
    })
    .onConflictDoNothing();
  const [row] = await access.s.tx
    .select()
    .from(onboardingKitStates)
    .where(
      and(eq(onboardingKitStates.caseId, access.row.id), eq(onboardingKitStates.formCode, code)),
    )
    .for('update');
  return row!;
}

/** HR's tick that a form is in order. Never on a scan the same person filed. */
export async function setVerified(
  access: CaseAccess,
  code: string,
  on: boolean,
  /** What the screen showed when HR ticked: refused when anything under it has changed since. */
  seen?: string,
): Promise<void> {
  stillOpen(access);
  const kit = await mustKit(access);
  const standing = standingOf(kit, code);
  if (on) {
    if (standing.status !== 'complete' && standing.status !== 'verified')
      throw new ConflictError('errors.onboarding.kit.notComplete');
    const mine = standing.slots.some(
      (s) => s.render?.purpose === 'paper' && s.render.recordedBy === access.userId,
    );
    if (mine) throw new ConflictError('errors.onboarding.kit.ownScan');
    if (seen !== standing.seal) throw new ConflictError('errors.onboarding.kit.changed');
  }
  const row = await stateRow(access, code);
  const hash = standing.seal;
  await access.s.tx
    .update(onboardingKitStates)
    .set(
      on
        ? {
            verifiedAt: new Date(),
            verifiedBy: access.userId,
            verifiedHash: hash,
            updatedBy: access.userId,
          }
        : { verifiedAt: null, verifiedBy: null, verifiedHash: null, updatedBy: access.userId },
    )
    .where(eq(onboardingKitStates.id, row.id));
  await access.s.audit({
    action: on ? 'onboarding.kit.verify' : 'onboarding.kit.unverify',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: code },
  });
}

export interface ChecklistInput {
  remarks: string | null;
  due: string | null;
  submitted?: boolean | undefined;
  verified?: boolean | undefined;
}

/**
 * HR's remarks and due date on a checklist line. The ticks of a line that stands for an uploaded
 * document come from the document itself; only a line with none is ticked here.
 */
export async function setChecklistRow(
  access: CaseAccess,
  code: string,
  rowKey: string,
  input: ChecklistInput,
): Promise<void> {
  stillOpen(access);
  const kit = await mustKit(access);
  const standing = standingOf(kit, code);
  const row = standing.form.blocks
    .flatMap((b) => (b.kind === 'checklist' ? b.rows : []))
    .find((r) => r.key === rowKey);
  if (!row) throw new NotFoundError();
  if (row.document && (input.submitted !== undefined || input.verified !== undefined))
    throw new ConflictError('errors.onboarding.kit.fromDocument');
  const state = await stateRow(access, code);
  const before = state.checklist[rowKey] ?? {};
  await access.s.tx
    .update(onboardingKitStates)
    .set({
      checklist: {
        ...state.checklist,
        [rowKey]: {
          ...before,
          ...(input.remarks === null ? { remarks: '' } : { remarks: input.remarks }),
          ...(input.due === null ? { due: '' } : { due: input.due }),
          ...(input.submitted === undefined ? {} : { submitted: input.submitted }),
          ...(input.verified === undefined ? {} : { verified: input.verified }),
        },
      },
      updatedBy: access.userId,
    })
    .where(eq(onboardingKitStates.id, state.id));
  await access.s.audit({
    action: 'onboarding.kit.checklist',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: code, line: rowKey },
  });
}

/** Names the colleague who signs a witness box online. Never the joiner. */
export async function setWitness(
  access: CaseAccess,
  code: string,
  slotId: string,
  userId: string | null,
): Promise<void> {
  stillOpen(access);
  const kit = await mustKit(access);
  const standing = standingOf(kit, code);
  const slot = signatureSlots(standing.form).find((s) => s.id === slotId && s.party === 'witness');
  if (!slot) throw new NotFoundError();
  if (userId) {
    const choices = await witnessChoices(access.s);
    if (!choices.some((c) => c.userId === userId) || userId === access.row.candidateUserId)
      throw new ValidationError('errors.onboarding.kit.badWitness');
    const taken = Object.entries(standing.state?.witnesses ?? {}).some(
      ([other, id]) => other !== slotId && id === userId,
    );
    if (taken) throw new ValidationError('errors.onboarding.kit.sameWitness');
  }
  const row = await stateRow(access, code);
  const witnesses = { ...row.witnesses };
  if (userId) witnesses[slotId] = userId;
  else delete witnesses[slotId];
  await access.s.tx
    .update(onboardingKitStates)
    .set({ witnesses, updatedBy: access.userId })
    .where(eq(onboardingKitStates.id, row.id));
  await supersede(
    access,
    kit.renders.filter(
      (r) =>
        r.formCode === code &&
        r.slot === slotId &&
        r.signState === 'unsigned' &&
        r.signerUserId !== userId,
    ),
    'Another witness was asked.',
  );
  await access.s.audit({
    action: 'onboarding.kit.witness',
    entityType: AUDIT.case,
    entityId: access.row.id,
    metadata: { form: code, slot: slotId, witness: userId },
  });
  if (userId) await notifyWitness(access, userId);
}

/** Colleagues who may be asked to witness online: active staff logins that may sign a named part. */
export async function witnessChoices(
  s: CaseAccess['s'],
): Promise<{ userId: string; name: string }[]> {
  return s.tx
    .selectDistinct({ userId: users.id, name: users.name })
    .from(users)
    .innerJoin(roleAssignments, eq(roleAssignments.userId, users.id))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roleAssignments.roleId))
    .where(
      and(
        eq(users.orgId, s.actor.orgId),
        eq(users.userType, 'staff'),
        eq(users.status, 'active'),
        inArray(rolePermissions.permission, [
          p['onboarding.kit.sign_named'],
          'onboarding.kit.*',
          'onboarding.*',
          '*',
        ]),
      ),
    )
    .orderBy(asc(users.name));
}

/** Whether a party has anything to fill or sign on a form. */
export const hasPart = (kit: KitDefinition, form: FormDefinition, party: Party): boolean =>
  signatureSlots(form).some((s) => s.party === party) ||
  (party !== 'witness' && partBlocks(form, party, kit.answers).length > 0);
