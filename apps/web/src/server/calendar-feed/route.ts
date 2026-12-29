import { NextResponse } from 'next/server';
import { getEnv } from '@solarhr/core';
import { createContext } from '../context';
import type { Context } from '../trpc';
import { readCalendarFeed } from './feed';

/*
 * GET /api/calendar-feed/[token]/calendar.ics: a person's calendar subscription. No sign-in and no
 * site password: the token in the address is the whole permission (see feed.ts).
 */

export async function respondToFeed(
  ctx: Pick<Context, 'getDb' | 'request'>,
  token: string,
): Promise<Response> {
  const reply = await readCalendarFeed(ctx.getDb(), {
    token,
    orgSlug: getEnv().AUTH_ORG_SLUG,
    ipAddress: ctx.request.ipAddress,
  });
  if (reply.status === 429) {
    return new NextResponse(null, {
      status: 429,
      headers: { 'retry-after': String(reply.retryAfter) },
    });
  }
  if (reply.status === 404) return new NextResponse(null, { status: 404 });
  return new NextResponse(reply.body, {
    status: 200,
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'inline; filename="solarhr.ics"',
      'cache-control': 'private, no-store',
    },
  });
}

export const handleFeed = (request: Request, token: string) =>
  respondToFeed(createContext({ req: request }), token);
