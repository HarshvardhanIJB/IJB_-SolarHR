import { and, eq, inArray } from '@solarhr/db/orm';
import {
  documents,
  joiningSettings,
  legalEntities,
  movementLetters,
  movements,
  people,
  type Database,
} from '@solarhr/db';
import {
  ConflictError,
  NotFoundError,
  systemActor,
  withScope,
  type ScopedSession,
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
import { jobOn, orgToday, trustedSession } from './context';
import { movementEvents, notifyQuietly } from './notify';
import { AUDIT, LETTER_DOCUMENT_TYPE, LETTER_TEMPLATES } from './permissions';

/*
 * The letter of an applied move: made by the worker from the published template of its kind, filed
 * on the person's documents and sent to them to sign.
 */

export interface LetterDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

const longDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));

export async function runMovementLetters(
  db: Database,
  deps: LetterDeps,
): Promise<{ ready: number; waiting: number; failed: number }> {
  const result = { ready: 0, waiting: 0, failed: 0 };
  const pending = await db
    .select({ id: movementLetters.id, orgId: movementLetters.orgId })
    .from(movementLetters)
    .where(inArray(movementLetters.status, ['queued', 'waiting_for_template']))
    .limit(50);
  for (const { id, orgId } of pending) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [letter] = await s.tx
          .select()
          .from(movementLetters)
          .where(eq(movementLetters.id, id))
          .for('update', { skipLocked: true });
        if (!letter || letter.documentId) return 'skipped' as const;
        const [move] = await s.tx
          .select()
          .from(movements)
          .where(eq(movements.id, letter.movementId));
        const [person] = await s.tx.select().from(people).where(eq(people.id, letter.personId));
        if (!move || !person) throw new NotFoundError();
        const templateKey = LETTER_TEMPLATES[move.kind];
        const published = await getPublishedVersion(s, templateKey).then(
          (v) => v,
          () => null,
        );
        if (!published) {
          if (letter.status !== 'waiting_for_template')
            await s.tx
              .update(movementLetters)
              .set({ status: 'waiting_for_template' })
              .where(eq(movementLetters.id, id));
          return 'waiting' as const;
        }
        const now = (deps.now ?? (() => new Date()))();
        const today = await orgToday(s.tx, orgId, now);
        const job = await jobOn(s, person.id, move.effectiveOn);
        const legalEntityId =
          letter.legalEntityId ??
          (
            await s.tx
              .select({ id: legalEntities.id })
              .from(legalEntities)
              .where(eq(legalEntities.orgId, orgId))
              .orderBy(legalEntities.code)
              .limit(1)
          )[0]!.id;
        const data: MergeData = {
          employeeName: person.fullName,
          employeeCode: job.employeeCode ?? '—',
          effectiveDate: longDate(move.effectiveOn),
          fromTitle: move.before.title,
          toTitle: move.after.title,
          fromDepartment: move.before.department,
          toDepartment: move.after.department,
          fromGrade: move.before.grade,
          toGrade: move.after.grade,
          fromLocation: move.before.location ?? '—',
          toLocation: move.after.location ?? '—',
          reportingTo: move.after.manager ?? '—',
        };
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const key of Object.keys(data)) if (!known.has(key)) delete data[key];
        const title = `${move.kind.charAt(0).toUpperCase()}${move.kind.slice(1)} letter`;
        const generated = await generateDocument(
          s,
          {
            templateKey,
            data,
            legalEntityId,
            departmentId: letter.departmentId,
            ownerEntityType: 'people.person',
            ownerEntityId: person.id,
            // A letter sent to sign is not yet the person's own document: they read it through
            // the signing request until they sign (`signMovementLetter` files it on them then).
            // Without a sign-in nothing is asked, so the letter is issued as it is.
            subjectUserId: person.userId ? null : person.id,
            title,
            documentTypeKey: LETTER_DOCUMENT_TYPE,
            issueDate: today,
          },
          deps,
        );
        let signingRequestId: string | null = null;
        if (person.userId) {
          // The signing window is the one the organisation uses for its joining papers.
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
          .update(movementLetters)
          .set({ status: 'ready', documentId: generated.documentId, signingRequestId })
          .where(eq(movementLetters.id, id));
        await notifyQuietly(
          s,
          movementEvents.letter,
          [person.userId],
          { kindName: move.kind },
          '/staff/me/moves',
        );
        return 'ready' as const;
      });
      if (outcome === 'ready') result.ready += 1;
      if (outcome === 'waiting') result.waiting += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(
        `[movements] letter failed: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
      );
    }
  }
  return result;
}

/** The letter of the signed-in person's own move. */
async function myLetter(s: ScopedSession, movementId: string) {
  const t = trustedSession(s);
  const [row] = await t.tx
    .select({ letter: movementLetters, userId: people.userId })
    .from(movementLetters)
    .innerJoin(people, eq(people.id, movementLetters.personId))
    .where(
      and(eq(movementLetters.orgId, s.actor.orgId), eq(movementLetters.movementId, movementId)),
    )
    .for('update', { of: movementLetters });
  return row && row.userId === s.actor.userId ? row.letter : null;
}

export async function movementLetterLink(
  s: ScopedSession,
  movementId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  const letter = await myLetter(s, movementId);
  if (!letter?.signingRequestId) throw new NotFoundError();
  const link = await requestSigningDownload(s, letter.signingRequestId, deps);
  return { url: link.url, fileName: link.fileName };
}

export async function signMovementLetter(
  s: ScopedSession,
  input: {
    movementId: string;
    method: 'typed' | 'drawn';
    typedName?: string | null;
    drawnPng?: string | null;
  },
  deps: DocumentDeps = {},
): Promise<void> {
  const letter = await myLetter(s, input.movementId);
  if (!letter) throw new NotFoundError();
  if (letter.status !== 'ready' || !letter.signingRequestId)
    throw new ConflictError('errors.movements.nothingToSign');
  await signDocument(
    s,
    {
      requestId: letter.signingRequestId,
      method: input.method,
      ...(input.typedName ? { typedName: input.typedName } : {}),
      ...(input.drawnPng
        ? { drawnPng: Uint8Array.from(Buffer.from(input.drawnPng, 'base64')) }
        : {}),
      consentAccepted: true,
    },
    deps,
  );
  const t = trustedSession(s);
  await t.tx
    .update(movementLetters)
    .set({ status: 'acknowledged', acknowledgedAt: new Date() })
    .where(eq(movementLetters.id, letter.id));
  // Signed: now the person's own document (self scope, their documents tab).
  if (letter.documentId)
    await t.tx
      .update(documents)
      .set({ subjectUserId: letter.personId })
      .where(and(eq(documents.orgId, s.actor.orgId), eq(documents.id, letter.documentId)));
  await s.audit({
    action: 'movements.letter.acknowledge',
    entityType: AUDIT,
    entityId: input.movementId,
    after: { status: 'acknowledged', method: input.method },
  });
}
