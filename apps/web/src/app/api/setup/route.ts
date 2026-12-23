import { z } from 'zod';
import { submitSetup } from '../../../lib/setup';

export const dynamic = 'force-dynamic';

const text = z.string().max(500);
const body = z.object({
  code: z.string().max(500),
  organisationName: text,
  entity: z.object({
    code: text,
    legalName: text,
    pan: text,
    addressLine1: text,
    city: text,
    stateCode: text,
    pincode: text,
  }),
  administrator: z.object({
    name: text,
    email: text,
    phoneNumber: text.optional(),
    password: z.string().max(500),
  }),
});

const json = (status: number, value: unknown) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

/**
 * POST /api/setup: the first run of a real site (lib/setup.ts). Answers 404 whenever the setup
 * screen does not exist. Never echoes what was typed.
 */
export async function POST(request: Request): Promise<Response> {
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json(400, { error: 'invalid' });
  const { code, ...input } = parsed.data;
  const outcome = await submitSetup(code, input);
  switch (outcome.status) {
    case 'not-found':
      return new Response('Not found', { status: 404 });
    case 'rate-limited':
      return json(429, { error: 'rateLimited' });
    case 'wrong-code':
      return json(403, { error: 'wrongCode' });
    case 'invalid':
      return json(422, { error: 'invalid', fields: outcome.errors });
    case 'failed':
      return json(500, { error: 'failed' });
    case 'done':
      return json(200, { ok: true });
  }
}
