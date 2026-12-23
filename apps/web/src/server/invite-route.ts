import { NextResponse } from 'next/server';
import { DomainError, loadActor, NotFoundError, withScope } from '@solarhr/core';
import { getCandidateInvite, getStaffInvite } from '@solarhr/module-recruitment';
import { createContext } from './context';
import { mfaEnrolmentMissing, type Context } from './trpc';

/*
 * GET /api/interviews/[id]/invite.ics (staff) and /api/candidate/interviews/[id]/invite.ics
 * (candidate): the calendar invite of one interview as an .ics file. Staff may read it when they
 * can see the interview (HR scope or on the panel); a candidate only for their own interview.
 * The content always reflects the interview now: same UID, current SEQUENCE, METHOD:CANCEL once cancelled.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function respond(
  request: Request,
  id: string,
  audience: 'staff' | 'candidate',
): Promise<Response> {
  return respondWith(createContext({ req: request }), id, audience);
}

/** The route's work on a request context (exported for its tests). */
export async function respondWith(
  ctx: Context,
  id: string,
  audience: 'staff' | 'candidate',
): Promise<Response> {
  if (!UUID.test(id)) return new NextResponse(null, { status: 404 });
  const session = await ctx.getSessionUser();
  if (!session) return new NextResponse(null, { status: 401 });
  if ((audience === 'staff') !== (session.userType === 'staff'))
    return new NextResponse(null, { status: 403 });
  const db = ctx.getDb();
  const actor = await loadActor(db, {
    orgId: session.orgId,
    userId: session.userId,
    request: ctx.request,
  });
  if (!actor.active) return new NextResponse(null, { status: 401 });
  // The same rule as every tRPC procedure: staff enrol their second factor before anything else.
  if (await mfaEnrolmentMissing(db, actor, session)) return new NextResponse(null, { status: 403 });
  try {
    const file =
      audience === 'staff'
        ? await withScope(db, actor, (s) => getStaffInvite(s, id))
        : await getCandidateInvite(db, actor, id);
    return new NextResponse(file.ics, {
      status: 200,
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        'content-disposition': `attachment; filename="${file.fileName}"`,
        'cache-control': 'private, no-store',
      },
    });
  } catch (error) {
    if (error instanceof NotFoundError) return new NextResponse(null, { status: 404 });
    if (error instanceof DomainError) return new NextResponse(null, { status: 403 });
    throw error;
  }
}

export const handleStaffInvite = (request: Request, id: string) => respond(request, id, 'staff');
export const handleCandidateInvite = (request: Request, id: string) =>
  respond(request, id, 'candidate');
