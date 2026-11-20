import { randomBytes } from 'node:crypto';
import { businessDate, ValidationError, type ScopedSession } from '@solarhr/core';
import { eq } from '@solarhr/db/orm';
import { orgs, type Executor } from '@solarhr/db';

export { slugify } from './util-pure';

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function assertDate(value: string, key = 'errors.recruitment.badDate'): string {
  if (!ISO_DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw new ValidationError(key);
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

export const sessionToday = (s: ScopedSession) => orgToday(s.tx, s.actor.orgId);

export function addDaysISO(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** A short random reference made of letters and digits that read clearly (no 0/o/1/l). */
export function randomRef(length = 8): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** Paise as a decimal string for JSON (bigint does not serialise). */
export const paiseText = (value: bigint) => value.toString();
