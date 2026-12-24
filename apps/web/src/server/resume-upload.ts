import { NextResponse } from 'next/server';
import { signalWorker } from './worker-signal';
import {
  consumeRateLimit,
  DomainError,
  loadActor,
  NotFoundError,
  ValidationError,
  withScope,
} from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import {
  openingScopeBySlug,
  RESUME_DOCUMENT_TYPE,
  RESUME_MAX_BYTES,
  RESUME_MEDIA_TYPES,
  RESUME_OWNER_TYPE,
} from '@solarhr/module-recruitment';
import { createContext } from './context';

/*
 * POST /api/careers/resume: a signed-in candidate uploads their resume (multipart, field `file`,
 * optional `slug` of the opening they are applying to). The file is stored through the document
 * store with the candidate as its owner. Type, size and content are checked here and again by the
 * store against the file's bytes; the client's claim is never trusted.
 */

const UPLOAD_LIMIT = { window: 3600, max: 20 } as const;
/** Multipart framing around the file. */
const OVERHEAD = 64 * 1024;

const fail = (status: number, error: string) => NextResponse.json({ error }, { status });

function statusFor(error: DomainError): number {
  if (error.code === 'errors.documents.tooLarge') return 413;
  if (error.code === 'errors.documents.mediaTypeNotAllowed') return 415;
  if (error instanceof NotFoundError) return 404;
  return error instanceof ValidationError ? 400 : 400;
}

export async function handleResumeUpload(request: Request): Promise<Response> {
  const ctx = createContext({ req: request });
  const session = await ctx.getSessionUser();
  if (!session) return fail(401, 'errors.auth.signedOut');
  if (session.userType !== 'candidate') {
    return fail(403, 'errors.recruitment.application.candidatesOnly');
  }
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (declared > RESUME_MAX_BYTES + OVERHEAD) return fail(413, 'errors.documents.tooLarge');

  const db = ctx.getDb();
  const actor = await loadActor(db, {
    orgId: session.orgId,
    userId: session.userId,
    request: ctx.request,
  });
  if (!actor.active) return fail(401, 'errors.auth.signedOut');

  // An upload queues resume reading: tell a quiet worker someone is here.
  signalWorker('queued');

  const limit = await consumeRateLimit(
    db,
    session.orgId,
    `careers-resume:user:${session.userId}`,
    UPLOAD_LIMIT,
  );
  if (!limit.allowed) return fail(429, 'errors.recruitment.application.rateLimited');

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail(400, 'errors.documents.empty');
  }
  const file = form.get('file');
  if (!(file instanceof File)) return fail(400, 'errors.documents.empty');
  if (file.size > RESUME_MAX_BYTES) return fail(413, 'errors.documents.tooLarge');
  if (file.size === 0) return fail(400, 'errors.documents.empty');
  if (!(RESUME_MEDIA_TYPES as readonly string[]).includes(file.type)) {
    return fail(415, 'errors.documents.mediaTypeNotAllowed');
  }
  const slug = form.get('slug');
  const scope =
    typeof slug === 'string' && slug ? await openingScopeBySlug(db, session.orgId, slug) : null;

  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const stored = await withScope(db, actor, (s) =>
      storeDocument(s, {
        // the candidate's own resume: named explicitly, because a file stored with no source is the system's.
        source: 'upload',
        typeKey: RESUME_DOCUMENT_TYPE,
        ownerEntityType: RESUME_OWNER_TYPE,
        ownerEntityId: session.userId,
        subjectUserId: session.userId,
        departmentId: scope?.departmentId ?? null,
        legalEntityId: scope?.legalEntityId ?? null,
        title: 'Resume',
        fileName: file.name || 'resume',
        mediaType: file.type,
        bytes,
      }),
    );
    return NextResponse.json({
      documentId: stored.document.id,
      fileName: stored.version.fileName,
      sizeBytes: stored.version.sizeBytes,
    });
  } catch (error) {
    if (error instanceof DomainError) return fail(statusFor(error), error.code);
    throw error;
  }
}
