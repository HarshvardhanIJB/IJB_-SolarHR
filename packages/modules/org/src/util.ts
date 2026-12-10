import {
  businessDate,
  grantsFor,
  hasPermission,
  ValidationError,
  type ScopedSession,
} from '@solarhr/core';
import { eq } from '@solarhr/db/orm';
import { orgs, type Executor } from '@solarhr/db';

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertDate(value: string): string {
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new ValidationError('errors.org.badDate');
  }
  return value;
}

/** The business date today in the org's time zone. */
export async function orgToday(
  ex: Executor,
  orgId: string,
  at: Date = new Date(),
): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata', at);
}

/** Day before an ISO date. */
export function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** The calendar day after an ISO date (zone-free). */
export function dayAfter(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Holds `permission` with the "all" scope (organisation-wide work). */
export function holdsOrgWide(s: ScopedSession, permission: string): boolean {
  return grantsFor(s.actor, permission).some((grant) => grant.scopeType === 'all');
}

export { hasPermission };
