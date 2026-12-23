import { expect, type Browser, type Page } from '@playwright/test';
import { findOrgIdBySlug, getEnv } from '@solarhr/core';
import { and, eq } from '@solarhr/db/orm';
import { employments, people, positions, twoFactors, users } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';
import { hydrated } from '../auth/fixtures';
import { enrolTotp, finishEnrolment, signInStaff } from '../auth/flows';

/*
 * Access administration on the real site made by `real-site/from-empty.spec.ts` (same server and
 * database). Only two things go to the database directly: an imported person (a record and a current
 * employment, as the data migration makes them) and, so the administrator can sign in again from
 * another test file, their second factor is reset (the authenticator secret lives in the other file).
 */

/** The first administrator made by the setup screen (`real-site/from-empty.spec.ts`). */
export const ADMIN = {
  name: 'Example Owner',
  email: 'owner@example.test',
  password: 'a long test password, not secret',
};

/** The real site's own database: the e2e database's name with `_real` (playwright.config.ts). */
function realDatabaseUrl(): string {
  const url = new URL(getEnv().DATABASE_URL);
  url.pathname = `${url.pathname}_real`;
  return url.toString();
}

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(realDatabaseUrl(), { max: 2 });
  return client.db;
}

async function orgId(): Promise<string> {
  return findOrgIdBySlug(database(), 'example-real');
}

/**
 * A person for this attempt: a retry gets its own (the first attempt may already have given the
 * earlier one a login).
 */
export function personFor(base: { name: string; email: string; password: string }, retry: number) {
  if (retry === 0) return base;
  const [local, domain] = base.email.split('@');
  return { ...base, name: `${base.name} ${retry + 1}`, email: `${local}.${retry + 1}@${domain}` };
}

/** An imported person with no login: a record with a work e-mail and a current employment. */
export async function importPerson(fullName: string, workEmail: string): Promise<string> {
  const db = database();
  const org = await orgId();
  const ref = `e2e-access:${workEmail}`;
  const [existing] = await db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, org), eq(people.importRef, ref)));
  if (existing) return existing.id;
  const [seat] = await db
    .insert(positions)
    .values({ orgId: org, code: `E2E-${workEmail}`.slice(0, 60), importRef: ref })
    .returning({ id: positions.id });
  const [person] = await db
    .insert(people)
    .values({ orgId: org, fullName, workEmail, importRef: ref })
    .returning({ id: people.id });
  await db
    .insert(employments)
    .values({ orgId: org, personId: person!.id, positionId: seat!.id, startDate: '2024-04-01' });
  return person!.id;
}

/** Test set-up only: the administrator's authenticator is reset so they can enrol again here. */
async function resetSecondFactor(email: string) {
  const db = database();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (!user) throw new Error(`no login ${email}: run the real-site project first`);
  await db.delete(twoFactors).where(eq(twoFactors.userId, user.id));
  await db.update(users).set({ twoFactorEnabled: false }).where(eq(users.id, user.id));
}

/** Signs a person in and enrols a new authenticator (the organisation requires a second factor). */
export async function signInAndEnrol(page: Page, who: { email: string; password: string }) {
  await signInStaff(page, who);
  await enrolTotp(page, who);
  await finishEnrolment(page);
  await hydrated(page);
}

export async function signInAdministrator(page: Page) {
  await resetSecondFactor(ADMIN.email);
  await signInAndEnrol(page, ADMIN);
}

/**
 * The invitation, used once in a fresh, signed-out browser: the person chooses a password, the link
 * is refused a second time, and they sign in and enrol their second factor before anything else.
 */
export async function useInvitation(
  browser: Browser,
  link: string,
  who: { name: string; email: string; password: string },
  viewport: { width: number; height: number },
  baseURL: string,
): Promise<Page> {
  const context = await browser.newContext({ viewport, baseURL, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Set up your sign-in' })).toBeVisible();
  const refused = page.getByTestId('invitation-state');
  await expect(page.getByTestId('invitation-form').or(refused)).toBeVisible();
  if (await refused.isVisible())
    throw new Error(`invitation refused: ${await refused.textContent()}`);
  await expect(page.getByText(`Hello ${who.name}.`, { exact: false })).toBeVisible();
  // The token is taken off the address bar at once.
  expect(new URL(page.url()).hash).toBe('');
  await page.getByLabel('New password', { exact: true }).fill(who.password);
  await page.getByLabel('Type it again', { exact: true }).fill(who.password);
  await page.getByRole('button', { name: 'Save my password' }).click();
  await expect(page.getByRole('heading', { name: 'Your password is saved' })).toBeVisible();
  await expect(page.getByText(`Sign in with ${who.email}`, { exact: false })).toBeVisible();

  // A fresh load: from /staff/invitation, the same address with only `#token` added would not reload.
  await page.goto('about:blank');
  await page.goto(link);
  await expect(page.getByText('This link has been used', { exact: true })).toBeVisible();
  await expect(page.getByTestId('invitation-state')).toContainText('Each invitation works once');

  await signInAndEnrol(page, who);
  return page;
}
