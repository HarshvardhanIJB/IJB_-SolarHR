import { sql } from '@solarhr/db/orm';
import type { Executor } from '@solarhr/db';

export interface RateLimitRule {
  /** Window length in seconds. */
  window: number;
  max: number;
}

/**
 * Atomically counts one hit for `key` in a fixed window and reports whether it is allowed.
 * Shared by every app instance because it lives in Postgres (`rate_limits`).
 */
export async function consumeRateLimit(
  db: Executor,
  orgId: string,
  key: string,
  rule: RateLimitRule,
): Promise<{ allowed: boolean; retryAfter: number | null }> {
  const result = await db.execute<{ count: number; elapsed: number }>(sql`
    insert into rate_limits (org_id, key, count, window_started_at)
    values (${orgId}, ${key}, 1, now())
    on conflict (org_id, key) do update set
      count = case
        when rate_limits.window_started_at <= now() - make_interval(secs => ${rule.window})
        then 1 else rate_limits.count + 1 end,
      window_started_at = case
        when rate_limits.window_started_at <= now() - make_interval(secs => ${rule.window})
        then now() else rate_limits.window_started_at end
    returning count, extract(epoch from now() - window_started_at)::float8 as elapsed`);
  const row = result.rows[0]!;
  if (row.count <= rule.max) return { allowed: true, retryAfter: null };
  return { allowed: false, retryAfter: Math.max(1, Math.ceil(rule.window - row.elapsed)) };
}
