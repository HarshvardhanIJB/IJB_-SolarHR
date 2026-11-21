import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { signInCandidate } from '../hiring/candidate';
import {
  CANDIDATES,
  OFFERS_APPROVER_STATE,
  OFFERS_CANDIDATE_STATE,
  OFFERS_HR_STATE,
  PEOPLE,
  type OffersRunEnv,
} from './env';
import {
  actorById,
  approveAs,
  closeOffersDb,
  createOffersOpening,
  makeLetters,
  makeReadyCandidate,
  restoreOffersData,
  runDates,
  saveDraftAs,
  sendAs,
  submitOfferAs,
  writeEnv,
} from './support';

/**
 * Starts the offers tests from clean data of this package's own: an opening on a vacant seat whose
 * budget sits inside the grade band, nine candidates ready for an offer (each with an account), and
 * three offers made through the module's services for the screen checks: a draft, one waiting for
 * approval and one that has been sent. Signs in the HR administrator, a second person who approves,
 * and the candidate who holds the sent offer.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('restore the data, make the offers and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(420_000);
  await restoreOffersData();
  const dates = runDates();
  const amounts = await createOffersOpening(dates.joiningDate);

  const hrContext = await browser.newContext(own(baseURL!));
  const hr = await signInAs(hrContext, baseURL!, PEOPLE.hr, ['hr_admin']);
  await hrContext.storageState({ path: OFFERS_HR_STATE });
  const approverContext = await browser.newContext(own(baseURL!));
  const approver = await signInAs(approverContext, baseURL!, PEOPLE.approver, ['hr_admin']);
  await approverContext.storageState({ path: OFFERS_APPROVER_STATE });
  await approverContext.close();
  const directorContext = await browser.newContext(own(baseURL!));
  await signInAs(directorContext, baseURL!, PEOPLE.director, ['director']);
  await directorContext.close();

  const applications: Record<string, string> = {};
  for (const key of Object.keys(CANDIDATES)) {
    applications[key] = (await makeReadyCandidate(key)).applicationId;
  }
  const hrActor = await actorById(hr.id);
  const approverActor = await actorById(approver.id);
  const env: OffersRunEnv = { ...dates, ...amounts, applications, offers: {} };

  // The three offers of the screen checks.
  env.offers.draft = await saveDraftAs(hrActor, applications.draft!, env, amounts.goodPay);
  const pending = await submitOfferAs(hrActor, applications.pending!, env, amounts.goodPay);
  env.offers.pending = pending.offerId;
  const sent = await submitOfferAs(hrActor, applications.sent!, env, amounts.goodPay);
  env.offers.sent = sent.offerId;
  await approveAs(approverActor, sent.approvalRequestId);
  await makeLetters();
  await sendAs(hrActor, sent.offerId);
  writeEnv(env);
  await closeOffersDb();

  const candidateContext = await browser.newContext(own(baseURL!));
  await signInCandidate(candidateContext, baseURL!, CANDIDATES.sent!.phone, { fixedPhone: true });
  await candidateContext.storageState({ path: OFFERS_CANDIDATE_STATE });
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const page = await hrContext.newPage();
  for (const path of [
    '/staff/hiring/offers',
    `/staff/hiring/offers/${applications.draft}`,
    `/staff/hiring/offers/${applications.sent}`,
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await page.close();
  const cPage = await candidateContext.newPage();
  await cPage.goto(`/candidate/offers/${sent.offerId}`, { waitUntil: 'networkidle' });
  await cPage.close();
  await hrContext.close();
  await candidateContext.close();
});
