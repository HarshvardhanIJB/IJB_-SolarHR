import type { BrowserContext } from '@playwright/test';
import { createOrgStaff, type OrgStaff } from './db';
import { enrolTotpViaApi } from '../auth/flows';

/** A signed-in staff session in `context` (two-step verified through the API): no sign-in screens. */
export async function signInAs(
  context: BrowserContext,
  baseURL: string,
  name: string,
  roles: string[],
): Promise<OrgStaff> {
  const staff = await createOrgStaff(name, roles);
  await enrolTotpViaApi(context.request, baseURL, staff);
  return staff;
}

import type { Browser, Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { hydrated } from '../auth/fixtures';

/** A second browser session (its own cookies and client address), signed in as a new user. */
export async function newSession(browser: Browser, baseURL: string, name: string, roles: string[]) {
  const [a, b, c] = randomBytes(3);
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 1440, height: 900 },
    reducedMotion: 'reduce',
    extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` },
  });
  const staff = await signInAs(context, baseURL, name, roles);
  const page = await context.newPage();
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return { context, page: page as Page, staff };
}
