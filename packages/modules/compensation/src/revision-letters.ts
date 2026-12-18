import { and, eq, inArray } from '@solarhr/db/orm';
import {
  joiningSettings,
  legalEntities,
  payAssignments,
  payRevisions,
  people,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  getFieldCipher,
  NotFoundError,
  ScopedSession,
  systemActor,
  withScope,
} from '@solarhr/core';
import type { DocumentDeps } from '@solarhr/core/documents';
import { createSigningRequest, requestSigningDownload, signDocument } from '@solarhr/core/esign';
import {
  generateDocument,
  getPublishedVersion,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { annualPayOf } from './assignments';
import { employmentFacts, orgToday } from './common';
import {
  AUDIT,
  REVISION_LETTER_DOCUMENT_TYPE,
  REVISION_LETTER_TEMPLATE,
  compensationPermissions as p,
} from './permissions';

/*
 * The revision letter: made by the worker from the published template once the revision is approved,
 * filed on the person's documents and sent to them to sign. It carries only that person's own
 * revision (their name, code, date, pay before and after); nobody else's figure is ever merged in.
 */

export interface RevisionLetterDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

const longDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));

/** Whole rupees with Indian grouping, and paise only when there are some. */
export function rupees(paise: bigint): string {
  const whole = paise / 100n;
  const rest = paise % 100n;
  const grouped = new Intl.NumberFormat('en-IN').format(whole);
  return rest === 0n ? `₹${grouped}` : `₹${grouped}.${rest.toString().padStart(2, '0')}`;
}

const REASON_WORDS: Record<string, string> = {
  revision: 'revision of pay',
  promotion: 'promotion',
  correction: 'correction of pay',
};

export async function runRevisionLetters(
  db: Database,
  deps: RevisionLetterDeps,
): Promise<{ ready: number; waiting: number; failed: number }> {
  const result = { ready: 0, waiting: 0, failed: 0 };
  const pending = await db
    .select({ id: payRevisions.id, orgId: payRevisions.orgId })
    .from(payRevisions)
    .where(inArray(payRevisions.letterStatus, ['queued', 'waiting_for_template']))
    .limit(50);
  for (const { id, orgId } of pending) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [rev] = await s.tx
          .select()
          .from(payRevisions)
          .where(eq(payRevisions.id, id))
          .for('update', { skipLocked: true });
        if (!rev || rev.letterDocumentId) return 'skipped' as const;
        const [after] = await s.tx
          .select()
          .from(payAssignments)
          .where(eq(payAssignments.id, rev.assignmentId));
        const [before] = rev.previousAssignmentId
          ? await s.tx
              .select()
              .from(payAssignments)
              .where(eq(payAssignments.id, rev.previousAssignmentId))
          : [];
        const [person] = await s.tx.select().from(people).where(eq(people.id, rev.personId));
        if (!after || !person || !['active', 'superseded'].includes(after.status))
          throw new NotFoundError();
        const published = await getPublishedVersion(s, REVISION_LETTER_TEMPLATE).then(
          (v) => v,
          () => null,
        );
        if (!published) {
          if (rev.letterStatus !== 'waiting_for_template')
            await s.tx
              .update(payRevisions)
              .set({ letterStatus: 'waiting_for_template' })
              .where(eq(payRevisions.id, id));
          return 'waiting' as const;
        }
        const now = (deps.now ?? (() => new Date()))();
        const today = await orgToday(s.tx, orgId);
        const facts = await employmentFacts(
          s,
          rev.employmentId,
          rev.effectiveFrom,
          p['compensation.revision.read'],
        );
        const legalEntityId =
          rev.legalEntityId ??
          (
            await s.tx
              .select({ id: legalEntities.id })
              .from(legalEntities)
              .where(eq(legalEntities.orgId, orgId))
              .orderBy(legalEntities.code)
              .limit(1)
          )[0]!.id;
        const newAnnual = await annualPayOf(s, after);
        const oldAnnual = before ? await annualPayOf(s, before) : null;
        const data: MergeData = {
          employeeName: person.fullName,
          employeeCode: facts.employeeCode ?? '—',
          title: facts.title,
          effectiveDate: longDate(rev.effectiveFrom),
          reasonWords: REASON_WORDS[after.reason] ?? 'revision of pay',
          previousAnnual: oldAnnual === null ? '—' : rupees(oldAnnual),
          newAnnual: rupees(newAnnual),
          newMonthly: rupees(newAnnual / 12n),
        };
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const key of Object.keys(data)) if (!known.has(key)) delete data[key];
        const title = 'Pay revision letter';
        const generated = await generateDocument(
          s,
          {
            templateKey: REVISION_LETTER_TEMPLATE,
            data,
            legalEntityId,
            departmentId: rev.departmentId,
            ownerEntityType: 'people.person',
            ownerEntityId: person.id,
            subjectUserId: person.id,
            title,
            documentTypeKey: REVISION_LETTER_DOCUMENT_TYPE,
            issueDate: today,
          },
          deps,
        );
        let signingRequestId: string | null = null;
        if (person.userId) {
          const [settings] = await s.tx
            .select({ days: joiningSettings.signingWindowDays })
            .from(joiningSettings)
            .where(eq(joiningSettings.orgId, orgId));
          const request = await createSigningRequest(
            s,
            {
              documentId: generated.documentId,
              signers: [{ userId: person.userId, roleLabel: 'Employee' }],
              expiresAt: new Date(now.getTime() + (settings?.days ?? 30) * 86_400_000),
              title,
            },
            deps,
          );
          signingRequestId = request.id;
        }
        await s.tx
          .update(payRevisions)
          .set({
            letterStatus: 'ready',
            letterDocumentId: generated.documentId,
            letterSigningRequestId: signingRequestId,
            letterAt: now,
          })
          .where(eq(payRevisions.id, id));
        await s.audit({
          action: 'compensation.revision.letter',
          entityType: AUDIT.revision,
          entityId: rev.employmentId,
          metadata: { recordId: id, documentId: generated.documentId },
        });
        return 'ready' as const;
      });
      if (outcome === 'ready') result.ready += 1;
      if (outcome === 'waiting') result.waiting += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(
        `[compensation] revision letter failed: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
      );
    }
  }
  return result;
}

/** The system session on the caller's transaction, for derived reads and writes the caller may not make. */
const trusted = (s: ScopedSession): ScopedSession =>
  new ScopedSession(s.tx, systemActor(s.actor.orgId), getFieldCipher());

export interface MyRevisionLetter {
  revisionId: string;
  effectiveFrom: string;
  status: string;
  /** A letter can be opened (and signed) once it is ready. */
  available: boolean;
  signed: boolean;
}

/** The signed-in person's own revision letters, never anyone else's. */
export async function myRevisionLetters(s: ScopedSession): Promise<MyRevisionLetter[]> {
  if (!s.actor.userId) return [];
  const rows = await trusted(s)
    .tx.select({ r: payRevisions })
    .from(payRevisions)
    .innerJoin(people, eq(people.id, payRevisions.personId))
    .where(and(eq(payRevisions.orgId, s.actor.orgId), eq(people.userId, s.actor.userId)))
    .orderBy(payRevisions.effectiveFrom);
  return rows
    .filter(({ r }) => ['ready', 'acknowledged'].includes(r.letterStatus))
    .map(({ r }) => ({
      revisionId: r.id,
      effectiveFrom: r.effectiveFrom,
      status: r.letterStatus,
      available: Boolean(r.letterSigningRequestId),
      signed: r.letterStatus === 'acknowledged',
    }));
}

async function myLetterRow(s: ScopedSession, revisionId: string) {
  const [row] = await trusted(s)
    .tx.select({ r: payRevisions, userId: people.userId })
    .from(payRevisions)
    .innerJoin(people, eq(people.id, payRevisions.personId))
    .where(and(eq(payRevisions.orgId, s.actor.orgId), eq(payRevisions.id, revisionId)))
    .for('update', { of: payRevisions });
  return row && row.userId && row.userId === s.actor.userId ? row.r : null;
}

export async function revisionLetterLink(
  s: ScopedSession,
  revisionId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const letter = await myLetterRow(s, revisionId);
  if (!letter?.letterSigningRequestId) throw new NotFoundError();
  const link = await requestSigningDownload(s, letter.letterSigningRequestId, deps);
  return { url: link.url, fileName: link.fileName };
}

export async function signRevisionLetter(
  s: ScopedSession,
  input: {
    revisionId: string;
    method: 'typed' | 'drawn';
    typedName?: string | null | undefined;
    drawnPng?: string | null | undefined;
  },
  deps: DocumentDeps = {},
): Promise<void> {
  const letter = await myLetterRow(s, input.revisionId);
  if (!letter) throw new NotFoundError();
  if (letter.letterStatus !== 'ready' || !letter.letterSigningRequestId)
    throw new ConflictError('errors.revisions.nothingToSign');
  await signDocument(
    s,
    {
      requestId: letter.letterSigningRequestId,
      method: input.method,
      ...(input.typedName ? { typedName: input.typedName } : {}),
      ...(input.drawnPng
        ? { drawnPng: Uint8Array.from(Buffer.from(input.drawnPng, 'base64')) }
        : {}),
      consentAccepted: true,
    },
    deps,
  );
  await trusted(s)
    .tx.update(payRevisions)
    .set({ letterStatus: 'acknowledged' })
    .where(eq(payRevisions.id, letter.id));
  await s.audit({
    action: 'compensation.revision.letter_signed',
    entityType: AUDIT.revision,
    entityId: letter.employmentId,
    metadata: { recordId: letter.id, method: input.method },
  });
}
