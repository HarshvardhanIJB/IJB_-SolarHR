import { TRPCClientError } from '@trpc/client';
import { dayFirst } from '../hooks';

/** Where a person's performance record lives. */
export function personHref(personId: string): string {
  return `/staff/performance/people/${personId}`;
}

/**
 * A past instant (feedback and note timestamps) as "30 Sep 2026", read in the viewer's own time
 * zone. This is only how a recorded moment is shown; "today" always comes from the server.
 */
export function instantDay(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '—';
  const month = String(at.getMonth() + 1).padStart(2, '0');
  const day = String(at.getDate()).padStart(2, '0');
  return dayFirst(`${at.getFullYear()}-${month}-${day}`);
}

/** The person (or the screen) is not there for this viewer: shown calmly, not as a failure. */
export function isHiddenError(error: unknown): boolean {
  if (!(error instanceof TRPCClientError)) return false;
  const message = String(error.message);
  return (
    message === 'errors.core.accessDenied' ||
    message === 'errors.core.notFound' ||
    message === 'errors.performance.personNotFound'
  );
}
