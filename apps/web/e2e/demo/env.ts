import { createHmac } from 'node:crypto';
import { findOrgIdBySlug } from '@solarhr/core';
import { demoSuggestions } from '@solarhr/db';
import { createTestClient } from '@solarhr/db/testing';

/** The site password the `demo` project's server is started with (see playwright.config.ts). */
export const SITE_PASSWORD = 'e2e-site-password';

/** Cookie that proves the visitor knows the site password (what the password screen sets). */
export function siteCookie(baseURL: string) {
  // Same recipe as src/lib/site-gate.ts (kept here because Playwright cannot load Next's modules).
  const secret = process.env['BETTER_AUTH_SECRET'] || 'solarhr-site-gate';
  return {
    name: 'solarhr-site',
    value: createHmac('sha256', secret).update(`site-password:${SITE_PASSWORD}`).digest('hex'),
    url: baseURL,
  };
}

/** People the "sign in as" panel lists, by key and the role label on screen. */
export const PEOPLE = [
  ['hradmin', 'HR admin'],
  ['hrexec', 'HR executive'],
  ['payroll', 'Payroll'],
  ['payrollexec', 'Payroll executive'],
  ['manager', 'Manager'],
  ['employee', 'Employee'],
  ['director', 'Director'],
  ['admin', 'System administrator'],
  ['interviewer', 'Interviewer'],
  ['itsupport', 'IT support'],
  ['officeadmin', 'Office administration'],
  ['former', 'Former employee'],
  ['candidate', 'Candidate'],
] as const;

/** The demo project's own database (playwright.config.ts derives the same name). */
function demoDatabaseUrl(): string {
  const url = new URL(
    process.env['DATABASE_URL'] ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr',
  );
  url.pathname = `${url.pathname}_demo`;
  return url.toString();
}

/** Fixed page the screen baselines filter on: no other test leaves suggestions there. */
export const SCREENS_PAGE = '/staff/people';

/** Three invented suggestions with fixed times, so the list looks the same on every run. */
export async function seedScreenSuggestions(): Promise<void> {
  const client = createTestClient(demoDatabaseUrl(), { max: 1 });
  try {
    const orgId = await findOrgIdBySlug(client.db, 'demo');
    await client.db
      .insert(demoSuggestions)
      .values([
        {
          id: '00000000-0000-4000-8000-0000000000a1',
          orgId,
          pagePath: SCREENS_PAGE,
          roleKey: 'hr_admin',
          body: 'Add a filter for the department.',
          createdAt: new Date('2026-11-20T09:30:00Z'),
        },
        {
          id: '00000000-0000-4000-8000-0000000000a2',
          orgId,
          pagePath: SCREENS_PAGE,
          roleKey: 'employee',
          body: 'The list is slow to open on my phone. It would help to show fewer columns by default.',
          createdAt: new Date('2026-11-21T05:10:00Z'),
        },
        {
          id: '00000000-0000-4000-8000-0000000000a3',
          orgId,
          pagePath: SCREENS_PAGE,
          roleKey: 'director',
          body: 'Nice and clear.',
          createdAt: new Date('2026-11-22T11:45:00Z'),
          notedAt: new Date('2026-11-22T12:00:00Z'),
        },
        {
          id: '00000000-0000-4000-8000-0000000000a4',
          orgId,
          pagePath: SCREENS_PAGE,
          roleKey: 'hiring_manager',
          body: 'Show the open positions on the home screen.',
          createdAt: new Date('2026-11-22T08:20:00Z'),
        },
      ])
      .onConflictDoNothing();
  } finally {
    await client.close();
  }
}

/**
 * No stored role key may be visible on a screen: not snake_case (hr_admin) and not a bare lower-case
 * key standing alone (employee), outside page addresses such as /staff/people and the display name "HR admin".
 */
export const RAW_ROLE_KEY =
  // "HR admin" and "Former employee" are display names; a raw key (`former_employee` too) is not.
  /\b(hr_admin|hr_executive|hiring_manager|former_employee)\b|(?<![\w/]|HR |Former )(admin|employee|director|payroll|candidate|interviewer)(?![\w/])/;
