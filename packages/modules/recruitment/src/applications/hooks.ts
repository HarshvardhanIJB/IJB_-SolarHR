import type { ScopedSession } from '@solarhr/core';
import type { applications } from '@solarhr/db';

/*
 * Packages that follow an application's life register here (WP-14 places it on the board and
 * queues the resume extraction). Hooks run in the same transaction that stored the application, so
 * a failure rolls the application back too; they must be quick and must not message anyone.
 */

export type ApplicationRow = typeof applications.$inferSelect;
export type ApplicationCreatedHook = (
  s: ScopedSession,
  application: ApplicationRow,
) => Promise<void>;

const createdHooks: ApplicationCreatedHook[] = [];

export function registerApplicationCreatedHook(hook: ApplicationCreatedHook): void {
  if (!createdHooks.includes(hook)) createdHooks.push(hook);
}

export async function runApplicationCreatedHooks(
  s: ScopedSession,
  application: ApplicationRow,
): Promise<void> {
  for (const hook of createdHooks) await hook(s, application);
}
