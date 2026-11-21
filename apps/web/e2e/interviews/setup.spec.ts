import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { signInCandidate } from '../hiring/candidate';
import { seedDemoCandidates } from '../pipeline/support';
import {
  CANDIDATE_PHONE,
  INTERVIEWS_CANDIDATE_STATE,
  INTERVIEWS_HR_STATE,
  INTERVIEWS_PANEL_STATE,
  PEOPLE,
} from './env';
import {
  closeInterviewDb,
  createInterviewOpening,
  restoreInterviewData,
  seedFlaggedApplicants,
  seedInterviewDemo,
} from './support';

/**
 * Starts the interview tests from the demo data: the seven demo candidates, a candidate account
 * with her own application, interviews with panels, two scorecards and a decision waiting for
 * approval, references, an assessment, a background check and a screening flag. Signs in the HR
 * administrator, a panel member and the candidate (the sessions the screen checks share).
 */
/** A context with its own client address, so the sign-ins of one setup never share a rate-limit bucket with anyone else's. */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('restore the demo data, make the interviews and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(420_000);
  await restoreInterviewData();
  await seedDemoCandidates();

  const hrContext = await browser.newContext(own(baseURL!));
  await signInAs(hrContext, baseURL!, PEOPLE.hr, ['hr_admin']);
  await hrContext.storageState({ path: INTERVIEWS_HR_STATE });

  const panelContext = await browser.newContext(own(baseURL!));
  const panel1 = await signInAs(panelContext, baseURL!, PEOPLE.panel1, ['interviewer']);
  await panelContext.storageState({ path: INTERVIEWS_PANEL_STATE });
  const other = await browser.newContext(own(baseURL!));
  const panel2 = await signInAs(other, baseURL!, PEOPLE.panel2, ['employee']);
  await other.close();
  const approver = await browser.newContext(own(baseURL!));
  await signInAs(approver, baseURL!, PEOPLE.approver, ['hr_admin']);
  await approver.close();

  await seedInterviewDemo({ panel1: panel1.id, panel2: panel2.id });
  await seedFlaggedApplicants(await createInterviewOpening());
  await closeInterviewDb();

  const candidateContext = await browser.newContext(own(baseURL!));
  await signInCandidate(candidateContext, baseURL!, CANDIDATE_PHONE, { fixedPhone: true });
  await candidateContext.storageState({ path: INTERVIEWS_CANDIDATE_STATE });
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const page = await hrContext.newPage();
  for (const path of [
    '/staff/hiring/interviews',
    '/staff/hiring/interview-settings',
    '/staff/hiring/candidates',
    '/staff/hiring/my-interviews',
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await page.close();
  await hrContext.close();
  await panelContext.close();
  await candidateContext.close();
});
