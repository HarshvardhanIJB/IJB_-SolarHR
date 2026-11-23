import { siteCookieValue, siteGateSecret, SITE_COOKIE } from '../../src/lib/site-gate';

/** The site password the `demo` project's server is started with (see playwright.config.ts). */
export const SITE_PASSWORD = 'e2e-site-password';

/** Cookie that proves the visitor knows the site password (what the password screen sets). */
export function siteCookie(baseURL: string) {
  return {
    name: SITE_COOKIE,
    value: siteCookieValue(SITE_PASSWORD, siteGateSecret()),
    url: baseURL,
  };
}

/** People the "sign in as" panel lists, by key and the role label on screen. */
export const PEOPLE = [
  ['hradmin', 'HR admin'],
  ['hrexec', 'HR executive'],
  ['payroll', 'Payroll'],
  ['manager', 'Manager'],
  ['employee', 'Employee'],
  ['director', 'Director'],
  ['admin', 'System administrator'],
  ['interviewer', 'Interviewer'],
  ['candidate', 'Candidate'],
] as const;
