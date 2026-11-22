import { and, desc, eq } from '@solarhr/db/orm';
import {
  onboardingConsents,
  onboardingWordings,
  orgs,
  type Database,
  type FormKind,
} from '@solarhr/db';
import { withScope, type Actor, type ScopedSession } from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import { candidateAccess, type CaseAccess } from './context';
import { loadItems, type ItemRow } from './cases';
import { FORM_ITEM_KEYS } from './forms';
import {
  completeItemUpload,
  documentProblems,
  itemDocumentLink,
  listItemDocuments,
  markToFollow,
  requestItemUpload,
  uploadTypeFor,
} from './files';
import { formLink, prepareForm, previewForm, signForm, type SignFormInput } from './forms-service';
import { getItem, IncompleteError, moveItem } from './items';
import { readSection, saveSection, submitSection, isSectionKey } from './sections';
import { readTaxAmounts } from './sections-misc';
import { firstOpenStep, STEPS, stepStatus, type StepKey, type StepStatus } from './steps';
import { daysToJoining, type CaseState, type ItemState } from './state';
import { sessionToday } from './context';
import { NotFoundError } from '@solarhr/core';

/*
 * What the candidate sees and does (ONB-01). Every call below starts from the signed-in candidate's
 * own account: the case is found by that account, so a case that is not theirs is "not found", never
 * "forbidden", and nobody can name a case id to reach another person's. The steps are a view over the
 * items; the data itself is read and written through the sections.
 */

export interface ItemSummary {
  key: string;
  kind: 'document' | 'section';
  label: string;
  hint: string;
  status: ItemState;
  mandatory: boolean;
  toFollowAllowed: boolean;
  toFollowDue: string | null;
  returnReason: string | null;
  enteredVia: string | null;
  /** The section of data this document proves (checklist data). */
  relatesTo: string | null;
}

export interface StepSummary {
  key: StepKey;
  status: StepStatus;
  items: ItemSummary[];
}

export interface CandidateCaseView {
  caseId: string;
  status: CaseState;
  companyName: string;
  positionTitle: string;
  joiningDate: string;
  dueDate: string;
  daysToJoining: number;
  today: string;
  reopenReason: string | null;
  steps: StepSummary[];
  /** Where to land: the first step that needs the candidate. */
  nextStep: StepKey;
  /** Items the candidate has finished out of those that count. */
  progress: { done: number; total: number };
  /** The questions that decide which documents apply have an answer (the first-job question). */
  waitingForAnswers: boolean;
}

export const itemSummary = (i: ItemRow): ItemSummary => ({
  key: i.key,
  kind: i.kind as 'document' | 'section',
  label: i.label,
  hint: i.hint,
  status: i.status as ItemState,
  mandatory: i.mandatory,
  toFollowAllowed: i.toFollowAllowed,
  toFollowDue: i.toFollowDue,
  returnReason: i.returnReason,
  enteredVia: i.enteredVia,
  relatesTo: i.relatesTo,
});

export async function buildSteps(items: ItemRow[]): Promise<StepSummary[]> {
  return STEPS.filter((k) => k !== 'review').map((key) => {
    const mine = items.filter((i) => i.step === key);
    return {
      key,
      status: stepStatus(
        mine.map((i) => ({ status: i.status as ItemState, mandatory: i.mandatory })),
      ),
      items: mine.map(itemSummary),
    };
  });
}

async function caseView(access: CaseAccess): Promise<CandidateCaseView> {
  const s = access.s;
  const items = await loadItems(s.tx, access.row.id);
  const steps = await buildSteps(items);
  const today = await sessionToday(s);
  const [org] = await s.tx.select({ name: orgs.name }).from(orgs).where(eq(orgs.id, s.actor.orgId));
  const counted = items.filter((i) => i.mandatory || i.status !== 'not_started');
  const facts = access.row.facts as { positionTitle?: string };
  return {
    caseId: access.row.id,
    status: access.row.status as CaseState,
    companyName: org?.name ?? '',
    positionTitle: facts.positionTitle ?? '',
    joiningDate: access.row.joiningDate,
    dueDate: access.row.dueDate,
    daysToJoining: daysToJoining(today, access.row.joiningDate),
    today,
    reopenReason: access.row.reopenReason,
    steps: [
      ...steps,
      {
        key: 'review',
        status:
          access.row.status === 'verified'
            ? 'done'
            : access.row.status === 'in_review'
              ? 'submitted'
              : 'not_started',
        items: [],
      },
    ],
    nextStep: firstOpenStep(steps),
    progress: {
      done: counted.filter((i) => ['submitted', 'accepted', 'to_follow'].includes(i.status)).length,
      total: counted.length,
    },
    waitingForAnswers: access.row.firstJob === null,
  };
}

const own = <R>(
  db: Database,
  actor: Actor,
  work: (access: CaseAccess) => Promise<R>,
  lock = false,
) =>
  withScope(db, actor, async (s: ScopedSession) =>
    work(await candidateAccess(s, undefined, { lock })),
  );

/** The candidate's case with its steps and progress, or null when they have none. */
export async function getMyCase(db: Database, actor: Actor): Promise<CandidateCaseView | null> {
  try {
    return await own(db, actor, caseView);
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}

export const getMySection = (db: Database, actor: Actor, key: string) =>
  own(db, actor, (access) => readSection(access, key));

export const saveMySection = (db: Database, actor: Actor, key: string, input: unknown) =>
  own(
    db,
    actor,
    async (access) => {
      await saveSection(access, key, input);
      return { status: (await getItem(access, key)).status };
    },
    true,
  );

/** Sends a step's section for checking (document items and sections alike). */
export const submitMyItem = (db: Database, actor: Actor, key: string) =>
  own(
    db,
    actor,
    async (access) => {
      const item = await getItem(access, key);
      if (item.kind === 'document') {
        const problems = await documentProblems(access, key);
        if (problems.length > 0) throw new IncompleteError(problems);
        return {
          status: await moveItem(access, await getItem(access, key, true), { action: 'submit' }),
        };
      }
      if (!isSectionKey(key)) throw new NotFoundError();
      return { status: await submitSection(access, key) };
    },
    true,
  );

// ------------------------------------------------------------------------------------ documents

export const getMyDocumentItem = (db: Database, actor: Actor, key: string) =>
  own(db, actor, async (access) => {
    const item = await getItem(access, key);
    return {
      item: itemSummary(item),
      type: await uploadTypeFor(access, key),
      files: await listItemDocuments(access, key),
      originalRequired: item.originalRequired,
    };
  });

export const requestMyUpload = (
  db: Database,
  actor: Actor,
  key: string,
  input: { fileName: string; mediaType: string; sizeBytes: number },
  deps: DocumentDeps = {},
) => own(db, actor, (access) => requestItemUpload(access, key, input, deps), true);

export const completeMyUpload = (
  db: Database,
  actor: Actor,
  key: string,
  intentId: string,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => completeItemUpload(access, key, intentId, deps), true);

export const getMyDocumentLink = (
  db: Database,
  actor: Actor,
  key: string,
  documentId: string,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => itemDocumentLink(access, key, documentId, deps));

export const markMyToFollow = (db: Database, actor: Actor, key: string) =>
  own(db, actor, (access) => markToFollow(access, key), true);

// --------------------------------------------------------------------------------------- forms

export const prepareMyForm = (db: Database, actor: Actor, kind: FormKind) =>
  own(db, actor, (access) => prepareForm(access, kind), true);
export const previewMyForm = (db: Database, actor: Actor, kind: FormKind) =>
  own(db, actor, (access) => previewForm(access, kind));
export const signMyForm = (
  db: Database,
  actor: Actor,
  kind: FormKind,
  input: SignFormInput,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => signForm(access, kind, input, deps), true);
export const getMyFormLink = (
  db: Database,
  actor: Actor,
  kind: FormKind,
  deps: DocumentDeps = {},
) => own(db, actor, (access) => formLink(access, kind, deps));

/** The wording of one consent as the candidate agreed to it (read again at any time). */
export const getMyAgreement = (db: Database, actor: Actor, kind: string) =>
  own(db, actor, async (access) => {
    const [row] = await access.s.tx
      .select({ consent: onboardingConsents, wording: onboardingWordings })
      .from(onboardingConsents)
      .innerJoin(onboardingWordings, eq(onboardingWordings.id, onboardingConsents.wordingId))
      .where(and(eq(onboardingConsents.caseId, access.row.id), eq(onboardingConsents.kind, kind)))
      .orderBy(desc(onboardingConsents.acceptedAt));
    if (!row) throw new NotFoundError();
    return {
      kind,
      acceptedAt: row.consent.acceptedAt.toISOString(),
      via: row.consent.via,
      version: row.wording.version,
      title: row.wording.title,
      body: row.wording.body,
    };
  });

export { FORM_ITEM_KEYS };

/** The tax section with the amounts the candidate declared (a mutation at the router: no amount in a URL). */
export const getMyTaxAmounts = (db: Database, actor: Actor) =>
  own(db, actor, (access) => readTaxAmounts(access));
