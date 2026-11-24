import { checkConfig } from '@solarhr/core';
import { getDb } from '../../../server/db';

export const dynamic = 'force-dynamic';

/**
 * Liveness for the host's health check: answers without touching the database, so a check never
 * wakes a sleeping database. `?deep=1` also pings it (for an owner checking by hand).
 */
export async function GET(request: Request): Promise<Response> {
  // Never healthy with a missing or malformed configuration (names only, no values).
  const problems = checkConfig();
  if (problems.length > 0) {
    return Response.json(
      { ok: false, config: 'invalid', variables: problems.map((p) => p.name) },
      { status: 503 },
    );
  }
  if (new URL(request.url).searchParams.get('deep') === '1') {
    try {
      const { latencyMs } = await getDb().ping();
      return Response.json({ ok: true, database: { ok: true, latencyMs } });
    } catch {
      return Response.json({ ok: false, database: { ok: false } }, { status: 503 });
    }
  }
  return Response.json({ ok: true });
}
