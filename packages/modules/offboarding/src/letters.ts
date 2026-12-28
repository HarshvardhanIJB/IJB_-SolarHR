import { z } from 'zod';
import { and, asc, eq, inArray, sql } from '@solarhr/db/orm';
import { exitLetters, legalEntities, people, type Database, type ExitCaseRow } from '@solarhr/db';
import {
  AccessDeniedError,
  ConflictError,
  getFieldCipher,
  hasPermission,
  loadActor,
  NotFoundError,
  ScopedSession,
  systemActor,
  withScope,
} from '@solarhr/core';
import { requestDownload, type DocumentDeps } from '@solarhr/core/documents';
import { createSigningRequest, signDocument } from '@solarhr/core/esign';
import {
  generateDocument,
  getPublishedVersion,
  parseFields,
  type MergeData,
  type PdfRenderer,
} from '@solarhr/core/templates';
import { continuousServiceStarts } from '@solarhr/module-org';
import { AUDIT, LETTER_DOCUMENT_TYPE, LETTER_TEMPLATES } from './constants';
import { casesResource, myPersonId, orgToday, requireUser, trustedSession } from './context';
import { requireInScope } from './cases';
import { clearanceOf } from './clearance';
import { caseRow, employmentRow, event, personToTell, personUser } from './load';
import { exitEvents, notifyQuietly } from './notify';
import { offboardingPermissions as p } from './permissions';
import { policyOn } from './policy';
import { letterBlock, lettersOffered, type LetterKind } from './pure/letters';

/*
 * Relieving and experience letters (OFF-05): two templates through the core template engine,
 * seeded and versioned like the movement letters. HR prepares them once the last working day has
 * passed, the employment is ended and clearance is complete (or overridden); the worker makes the
 * PDF and asks the chosen authorised signatory (never the leaver) to sign; the person downloads the
 * signed letter. A letter prints who, which role and from when to when: never the exit reason, pay
 * or any identifier.
 */

export interface LetterDeps extends DocumentDeps {
  renderer: PdfRenderer;
}

export const longDate = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));

/** Why each letter of a case may not be prepared yet (null when it may). */
export async function letterBlocks(
  s: ScopedSession,
  row: ExitCaseRow,
): Promise<Record<LetterKind, string | null>> {
  const today = await orgToday(s.tx, s.actor.orgId);
  const { state } = await clearanceOf(s, row);
  // Read from the employment as it stands, whoever recorded the end.
  const { endDate } = await employmentRow(s, row.employmentId);
  const block = (kind: LetterKind) =>
    letterBlock({
      kind,
      reason: row.reason,
      stage: row.stage,
      today,
      lastDay: row.approvedLastDay,
      employmentEnded:
        endDate !== null && row.approvedLastDay !== null && endDate <= row.approvedLastDay,
      clearanceComplete: state.complete,
      overridden: row.clearanceOverrideAt !== null,
    });
  return {
    relieving: block('relieving'),
    experience: block('experience'),
    termination: block('termination'),
  };
}

/** Staff who may sign this person's letters (they hold `offboarding.letter.sign` in scope). */
export async function signatories(
  s: ScopedSession,
  caseId: string,
): Promise<{ userId: string; name: string }[]> {
  const row = await caseRow(s, caseId);
  await requireInScope(s, row, p['offboarding.letter.issue']);
  const leaver = await personUser(s, row.personId);
  const today = await orgToday(s.tx, s.actor.orgId);
  const found = await trustedSession(s).tx.execute<{ id: string; name: string }>(sql`
    select distinct u.id, u.name from users u
      join role_assignments ra on ra.user_id = u.id and ra.org_id = u.org_id
      join role_permissions rp on rp.role_id = ra.role_id
     where u.org_id = ${s.actor.orgId}::uuid and u.status = 'active' and u.user_type = 'staff'
       and rp.permission in ('offboarding.letter.sign', 'offboarding.letter.*', 'offboarding.*', '*')
       and ra.effective_from <= ${today}::date
       and (ra.effective_to is null or ra.effective_to >= ${today}::date)
     order by u.name`);
  const out: { userId: string; name: string }[] = [];
  for (const u of found.rows) {
    if (u.id === leaver) continue;
    if (await signerCovers(s, u.id, row)) out.push({ userId: u.id, name: u.name });
  }
  return out;
}

async function signerCovers(s: ScopedSession, userId: string, row: ExitCaseRow): Promise<boolean> {
  const actor = await loadActor(s.tx, { orgId: s.actor.orgId, userId });
  if (!actor.active || !hasPermission(actor, p['offboarding.letter.sign'])) return false;
  const as = new ScopedSession(s.tx, actor, getFieldCipher());
  return as.allows(casesResource, p['offboarding.letter.sign'], {
    orgId: s.actor.orgId,
    legalEntityId: row.legalEntityId,
    departmentId: row.departmentId,
    personId: row.personId,
  });
}

export const prepareInput = z.object({ caseId: z.uuid(), signerUserId: z.uuid() });

/** HR queues the letters the case offers; the worker makes them. */
export async function prepareLetters(
  s: ScopedSession,
  raw: z.input<typeof prepareInput>,
): Promise<{ queued: LetterKind[] }> {
  const input = prepareInput.parse(raw);
  const userId = requireUser(s);
  const row = await caseRow(s, input.caseId, { lock: true });
  await requireInScope(s, row, p['offboarding.letter.issue']);
  const leaver = await personUser(s, row.personId);
  if (leaver === userId) throw new ConflictError('errors.offboarding.ownExit');
  if (input.signerUserId === leaver) throw new ConflictError('errors.offboarding.signerIsLeaver');
  if (!(await signerCovers(s, input.signerUserId, row)))
    throw new ConflictError('errors.offboarding.notSignatory');
  const blocks = await letterBlocks(s, row);
  const existing = await trustedSession(s)
    .tx.select({ kind: exitLetters.kind })
    .from(exitLetters)
    .where(eq(exitLetters.caseId, row.id));
  const queued: LetterKind[] = [];
  for (const kind of lettersOffered(row.reason)) {
    if (existing.some((e) => e.kind === kind)) continue;
    const block = blocks[kind];
    if (block) throw new ConflictError(`errors.offboarding.${block}`);
    await trustedSession(s).tx.insert(exitLetters).values({
      orgId: s.actor.orgId,
      caseId: row.id,
      personId: row.personId,
      kind,
      signerUserId: input.signerUserId,
      requestedBy: userId,
      legalEntityId: row.legalEntityId,
      departmentId: row.departmentId,
    });
    queued.push(kind);
  }
  if (queued.length === 0) throw new ConflictError('errors.offboarding.lettersPrepared');
  await event(s, row, 'letters_prepared');
  await s.audit({
    action: 'offboarding.letters.prepared',
    entityType: AUDIT.case,
    entityId: row.id,
    after: { kinds: queued, signer: input.signerUserId },
  });
  return { queued };
}

/** The worker: makes queued letters from the published templates and asks the signatory. */
export async function runExitLetters(
  db: Database,
  deps: LetterDeps,
): Promise<{ ready: number; waiting: number; failed: number }> {
  const result = { ready: 0, waiting: 0, failed: 0 };
  const pending = await db
    .select({ id: exitLetters.id, orgId: exitLetters.orgId })
    .from(exitLetters)
    .where(inArray(exitLetters.status, ['queued', 'waiting_for_template']))
    // Queued before waiting, the longest untouched first: blocked rows never starve the rest.
    .orderBy(asc(exitLetters.status), asc(exitLetters.updatedAt))
    .limit(50);
  for (const { id, orgId } of pending) {
    try {
      const outcome = await withScope(db, systemActor(orgId), async (s) => {
        const [letter] = await s.tx
          .select()
          .from(exitLetters)
          .where(eq(exitLetters.id, id))
          .for('update', { skipLocked: true });
        if (!letter || letter.documentId) return 'skipped' as const;
        const templateKey = LETTER_TEMPLATES[letter.kind as LetterKind];
        const published = await getPublishedVersion(s, templateKey).then(
          (v) => v,
          () => null,
        );
        if (!published) {
          if (letter.status !== 'waiting_for_template')
            await s.tx
              .update(exitLetters)
              .set({ status: 'waiting_for_template' })
              .where(eq(exitLetters.id, id));
          return 'waiting' as const;
        }
        const row = await caseRow(s, letter.caseId);
        // Checked again as it is drawn: the person may have been reinstated since it was asked for.
        if ((await letterBlocks(s, row))[letter.kind as LetterKind]) {
          await s.tx
            .update(exitLetters)
            .set({ updatedAt: new Date() })
            .where(eq(exitLetters.id, id));
          return 'skipped' as const;
        }
        const [person] = await s.tx.select().from(people).where(eq(people.id, letter.personId));
        if (!person || !row.approvedLastDay) throw new NotFoundError();
        const now = (deps.now ?? (() => new Date()))();
        const today = await orgToday(s.tx, orgId, now);
        const facts = await jobWords(s, row.employmentId, row.approvedLastDay);
        const data: MergeData = {
          employeeName: person.fullName,
          employeeCode: facts.employeeCode ?? '—',
          designation: facts.designation,
          department: facts.department,
          serviceStart: longDate(facts.serviceStart ?? row.noticeStart),
          lastWorkingDay: longDate(row.approvedLastDay),
          noticeDates: letter.kind === 'termination' ? await noticeDates(s, row.id) : '',
        };
        const known = new Set(parseFields(published.version.fields).map((f) => f.key));
        for (const key of Object.keys(data)) if (!known.has(key)) delete data[key];
        const title = LETTER_TITLES[letter.kind as LetterKind];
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
        const generated = await generateDocument(
          s,
          {
            templateKey,
            data,
            legalEntityId,
            departmentId: letter.departmentId,
            // Not the person's document: they would read it unsigned in their own file. They get
            // it, once signed, from their exit page (`letterLink`).
            ownerEntityType: 'offboarding.exit_letter',
            ownerEntityId: letter.id,
            subjectUserId: null,
            title,
            documentTypeKey: LETTER_DOCUMENT_TYPE,
            issueDate: today,
          },
          deps,
        );
        const policy = await policyOn(s, today);
        const request = await createSigningRequest(
          s,
          {
            documentId: generated.documentId,
            signers: [{ userId: letter.signerUserId, roleLabel: 'Authorised signatory' }],
            expiresAt: new Date(now.getTime() + policy.letterSigningDays * 86_400_000),
            title,
          },
          deps,
        );
        await s.tx
          .update(exitLetters)
          .set({ status: 'ready', documentId: generated.documentId, signingRequestId: request.id })
          .where(eq(exitLetters.id, id));
        await notifyQuietly(
          s,
          exitEvents.letterToSign,
          [letter.signerUserId],
          { personName: person.fullName },
          `/staff/people/exits/${row.id}`,
        );
        return 'ready' as const;
      });
      if (outcome === 'ready') result.ready += 1;
      if (outcome === 'waiting') result.waiting += 1;
    } catch (error) {
      result.failed += 1;
      console.warn(
        `[offboarding] letter failed: ${(error as Error).name} ${(error as { code?: string }).code ?? ''}`,
      );
    }
  }
  return result;
}

const LETTER_TITLES: Record<LetterKind, string> = {
  relieving: 'Relieving letter',
  experience: 'Experience letter',
  termination: 'Termination of service letter',
};

/**
 * The days the notices of the absence case behind an exit were posted or handed over: of a post that
 * came back and was sent again, the day of the one that did not come back.
 */
async function noticeDates(s: ScopedSession, exitCaseId: string): Promise<string> {
  const found = await s.tx.execute<{ step: number; sent_on: string }>(sql`
    select n.step,
           coalesce(min(d.sent_on) filter (where v.outcome is distinct from 'returned'),
                    min(d.sent_on))::text as sent_on
      from absence_cases c
      join absence_notices n on n.case_id = c.id
      join absence_dispatches d on d.notice_id = n.id and d.channel <> 'email'
      left join absence_deliveries v on v.dispatch_id = d.id
     where c.org_id = ${s.actor.orgId}::uuid and c.exit_case_id = ${exitCaseId}::uuid
     group by n.step order by n.step`);
  return found.rows.map((r) => longDate(r.sent_on)).join(', ');
}

/** What a letter prints: the start of continuous service (WP-55), not the last seat's start. */
export async function jobWords(s: ScopedSession, employmentId: string, lastDay: string) {
  const starts = await continuousServiceStarts(s.tx, s.actor.orgId, [employmentId]);
  const result = await s.tx.execute<{
    title: string | null;
    designation: string | null;
    department: string | null;
    code: string | null;
  }>(sql`
    select v.title, dz.name as designation, d.name as department, ed.employee_code as code
      from employments e
      join position_versions v on v.position_id = e.position_id and v.org_id = e.org_id
       and v.effective_from <= ${lastDay}::date
       and (v.effective_to is null or v.effective_to >= ${lastDay}::date)
      left join designations dz on dz.id = v.designation_id
      left join departments d on d.id = v.department_id
      left join employment_details ed on ed.employment_id = e.id
     where e.id = ${employmentId}::uuid
     limit 1`);
  const r = result.rows[0];
  return {
    serviceStart: starts.get(employmentId) ?? null,
    designation: r?.designation ?? r?.title ?? '—',
    department: r?.department ?? '—',
    employeeCode: r?.code ?? null,
  };
}

export const signInput = z.object({
  letterId: z.uuid(),
  method: z.enum(['typed', 'drawn']),
  typedName: z.string().trim().max(80).nullish(),
  drawnPng: z.string().max(400_000).nullish(),
});

/** The authorised signatory signs (only the one asked, never the leaver). */
export async function signLetter(
  s: ScopedSession,
  raw: z.input<typeof signInput>,
  deps: DocumentDeps = {},
): Promise<void> {
  const input = signInput.parse(raw);
  const userId = requireUser(s);
  const [letter] = await trustedSession(s)
    .tx.select()
    .from(exitLetters)
    .where(and(eq(exitLetters.orgId, s.actor.orgId), eq(exitLetters.id, input.letterId)))
    .for('update');
  if (!letter || letter.signerUserId !== userId) throw new NotFoundError();
  if ((await personUser(s, letter.personId)) === userId)
    throw new ConflictError('errors.offboarding.signerIsLeaver');
  if (letter.status !== 'ready' || !letter.signingRequestId)
    throw new ConflictError('errors.offboarding.nothingToSign');
  if (!hasPermission(s.actor, p['offboarding.letter.sign'])) throw new AccessDeniedError();
  const block = (await letterBlocks(s, await caseRow(s, letter.caseId)))[letter.kind as LetterKind];
  if (block) throw new ConflictError(`errors.offboarding.${block}`);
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
  await trustedSession(s)
    .tx.update(exitLetters)
    .set({ status: 'signed', signedAt: new Date() })
    .where(eq(exitLetters.id, letter.id));
  const row = await caseRow(s, letter.caseId);
  await event(s, row, `${letter.kind}_signed`);
  await s.audit({
    action: 'offboarding.letter.signed',
    entityType: AUDIT.case,
    entityId: row.id,
    after: { kind: letter.kind, method: input.method },
  });
  await notifyQuietly(
    s,
    exitEvents.letterReady,
    [await personToTell(s, row)],
    {},
    '/staff/me/exit',
  );
}

/**
 * A link to a letter's file: for the person (signed letters only), the signatory, or HR who may
 * issue letters for them. The person's own reads are audited like any other.
 */
export async function letterLink(
  s: ScopedSession,
  letterId: string,
  deps: DocumentDeps = {},
): Promise<{ url: string; fileName: string }> {
  requireUser(s);
  const [letter] = await trustedSession(s)
    .tx.select()
    .from(exitLetters)
    .where(and(eq(exitLetters.orgId, s.actor.orgId), eq(exitLetters.id, letterId)));
  if (!letter?.documentId) throw new NotFoundError();
  const own = (await myPersonId(s)) === letter.personId;
  if (own) {
    if (letter.status !== 'signed') throw new NotFoundError();
  } else if (letter.signerUserId !== s.actor.userId) {
    await requireInScope(s, await caseRow(s, letter.caseId), p['offboarding.letter.issue']);
  }
  const link = await requestDownload(trustedSession(s), letter.documentId, {}, deps);
  await s.audit({
    action: 'offboarding.letter.downloaded',
    entityType: AUDIT.case,
    entityId: letter.caseId,
    metadata: { kind: letter.kind, own },
  });
  return { url: link.url, fileName: link.fileName };
}
