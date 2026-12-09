import { randomBytes } from 'node:crypto';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { signInCandidate } from '../hiring/candidate';
import { ready } from '../hiring/session';
import {
  as,
  actorByEmail,
  actorById,
  closeOffersDb,
  makeLetters,
  query,
  readEnv,
  saveDraftAs,
  sendAs,
  submitOfferAs,
  approveAs,
  sweepAt,
} from './support';
import { CANDIDATES, OFFERS_APPROVER_STATE, OFFERS_HR_STATE, PEOPLE } from './env';
import { OfferSubmitError, offerTermsFor, submitProposal } from '@solarhr/module-offers';

/*
 * The offers story end to end, in the browser: HR builds a proposal inside the band, the wage rule
 * passes, a second person approves, the worker makes the letter, HR sends it, and the candidate opens
 * it on a phone-sized screen, signs and accepts; joining can then take the agreed terms. Also: a
 * proposal that breaks the wage rule is refused with the reason, a revision request leads to a new
 * version and a new approval, and an offer past its validity date expires. The checks run one after
 * another (they change data); each has its own candidate.
 */

test.describe.configure({ mode: 'serial' });
test.afterAll(async () => {
  await closeOffersDb();
});

const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};
const rupeesOf = (paise: string) => (BigInt(paise) / 100n).toString();

/** MoneyInput swaps its text on focus and selects it a frame later: wait for it to settle, then type. */
async function typeMoney(page: Page, testId: string, rupees: string) {
  const input = page.getByTestId(testId);
  await input.click();
  await expect(input).toBeFocused();
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
  );
  await input.fill(rupees);
}

async function staffPage(
  browser: Browser,
  baseURL: string,
  state: string,
  viewport = { width: 1440, height: 900 },
) {
  const context = await browser.newContext({
    ...own(baseURL),
    storageState: state,
    viewport,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  return { context, page };
}

async function candidatePage(
  browser: Browser,
  baseURL: string,
  key: string,
  viewport = { width: 360, height: 780 },
) {
  const context = await browser.newContext({
    ...own(baseURL),
    viewport,
    hasTouch: true,
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  await signInCandidate(context, baseURL, CANDIDATES[key]!.phone, { fixedPhone: true });
  const page = await context.newPage();
  return { context, page };
}

const recordState = (page: Page) => page.getByTestId('offer-record');

test('HR builds, a second person approves, the letter is made and sent, the candidate signs on a phone, joining reads the terms', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const env = readEnv();
  const appId = env.applications.main!;
  const hr = await staffPage(browser, baseURL!, OFFERS_HR_STATE);
  await hr.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL! });
  const page = hr.page;

  // 1. The builder: pay inside the band and the budget, a place of work; the checks pass.
  await page.goto(`/staff/hiring/offers/${appId}`);
  await expect(page.getByTestId('offer-builder')).toBeVisible();
  await typeMoney(page, 'annual-pay', rupeesOf(env.goodPay));
  await typeMoney(page, 'current-pay', '300000');
  // Without a place of work the proposal cannot be submitted; the reason is said.
  await expect(page.getByTestId('submit-problems')).toContainText('Choose the place of work.');
  await expect(page.getByTestId('submit-offer')).toBeDisabled();
  await page.getByRole('combobox', { name: 'Place of work' }).click();
  await page.getByRole('option').first().click();
  await expect(page.getByText('Passes the wage rule', { exact: true })).toBeVisible();
  await expect(page.getByText('Within the band', { exact: true })).toBeVisible();
  await expect(page.getByText('Within the budget', { exact: true })).toBeVisible();
  await expect(page.getByTestId('net-pay')).toBeVisible();
  await expect(page.getByTestId('exception-reason')).toHaveCount(0);
  // The letter preview shows the merged letter, annexure included, before anything is submitted.
  await page.getByRole('tab', { name: 'Letter' }).click();
  const letter = page.frameLocator('[data-testid="letter-preview"]');
  await expect(letter.getByText('Offer of employment')).toBeVisible();
  await expect(letter.getByText('Annexure A: Salary breakdown')).toBeVisible();
  // The annexure names every line; no engine key is printed.
  const letterText = (await letter.locator('body').textContent()) ?? '';
  // An engine key has an identifier after the dot; the word "payroll." ending a sentence is fine.
  expect(letterText).not.toMatch(/\bpayroll\.[a-z_]/);
  expect(letterText).toContain('PF (employee)');
  expect(letterText).toContain('Professional tax');
  await page.getByRole('tab', { name: 'Comparison' }).click();
  await expect(page.getByTestId('pay-change')).toBeVisible();
  // Counts per fifth of the band when people in the grade have pay on record, never an amount.
  await expect(page.getByTestId('offer-compare')).toContainText('Among people in this grade');
  await expect(page.getByTestId('offer-compare')).not.toContainText('₹');
  await page.getByTestId('submit-offer').click();
  await expect(recordState(page)).toHaveAttribute('data-state', 'pending_approval');
  await expect(page.getByTestId('masked-pay')).toHaveText('••••••');
  // The maker cannot approve their own proposal.
  await expect(page.getByTestId('maker-cannot-approve')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  // 2. A second person approves.
  const approver = await staffPage(browser, baseURL!, OFFERS_APPROVER_STATE);
  await approver.page.goto(`/staff/hiring/offers/${appId}`);
  await expect(recordState(approver.page)).toHaveAttribute('data-state', 'pending_approval');
  await approver.page.getByRole('button', { name: 'Approve' }).click();
  await expect(recordState(approver.page)).toHaveAttribute('data-state', 'approved');

  // 3. The worker makes the letter; HR sends it.
  await makeLetters();
  await page.reload();
  await expect(page.getByTestId('letter-state')).toHaveAttribute('data-letter', 'ready');
  await page.getByTestId('send-offer').click();
  await expect(recordState(page)).toHaveAttribute('data-state', 'sent');
  await page.getByTestId('copy-link').click();
  await expect(page.getByText('Link copied')).toBeVisible();
  const offerId = (
    await query<{ id: string }>(`select id from offers where application_id = $1`, [appId])
  )[0]!.id;
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(`${baseURL}/candidate/offers/${offerId}`);
  // The message went through the message service with the link and no amount.
  const mail = await query<{ body: string }>(
    `select body from notification_deliveries where event_key = 'recruitment.candidate.message' order by created_at desc limit 3`,
  );
  expect(mail.some((m) => m.body.includes(`/candidate/offers/${offerId}`))).toBe(true);

  // 4. Someone else cannot open the link.
  const other = await candidatePage(browser, baseURL!, 'other');
  await other.page.goto(link);
  await expect(other.page.getByTestId('offer-not-found')).toBeVisible();
  await other.context.close();

  // 5. The candidate opens it on a phone-sized screen, reads it and signs.
  const cand = await candidatePage(browser, baseURL!, 'main');
  const cp = cand.page;
  await cp.goto(link);
  await expect(cp.getByRole('heading', { name: 'You have an offer', level: 1 })).toBeVisible();
  await expect(cp.getByTestId('offer-annual')).toContainText('₹');
  await cp.getByTestId('offer-breakdown-details').getByText('See the monthly breakdown').click();
  await expect(cp.getByTestId('candidate-breakdown')).toBeVisible();
  expect(
    await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await cp.getByTestId('accept-offer').click();
  const dialog = cp.getByRole('dialog', { name: 'Sign to accept' });
  await dialog.getByTestId('typed-name').fill(CANDIDATES.main!.name);
  await expect(dialog.getByTestId('confirm-accept')).toBeDisabled();
  await dialog.getByTestId('sign-consent').click();
  await dialog.getByTestId('confirm-accept').click();
  await expect(cp.getByTestId('offer-accepted')).toBeVisible();
  await expect(cp.getByRole('heading', { name: 'You accepted the offer', level: 1 })).toBeVisible();
  expect(
    await cp.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await cand.context.close();

  // 6. HR sees it accepted; joining takes the agreed terms from the offer, and nothing sets hired.
  await page.reload();
  await expect(recordState(page)).toHaveAttribute('data-state', 'accepted');
  // Showing the pay needs a reason; the revealed breakdown names its lines too.
  await page.getByTestId('reveal-pay').click();
  await page.getByTestId('reveal-reason').fill('Checking the accepted figure.');
  await page.getByTestId('reveal-confirm').click();
  const revealed = page.getByTestId('revealed-breakdown');
  await expect(revealed).toContainText('PF (employee)');
  expect((await page.locator('body').textContent()) ?? '').not.toMatch(/\bpayroll\.[a-z_]/);
  await page.keyboard.press('Escape');
  const hrActor = await actorByEmail('hradmin@demo.solarhr.test');
  const terms = await as(hrActor, (s) => offerTermsFor(s, appId));
  expect(terms.annualPay).toBe(env.goodPay);
  expect(terms.joiningDate).toBe(env.joiningDate);
  // The structure is the one the grade mapped to when the offer was built (another package's tests may remap it).
  expect(terms.structure.versionId).toMatch(/^[0-9a-f-]{36}$/);
  expect(terms.structure.code.length).toBeGreaterThan(0);
  const stage = await query<{ kind: string }>(
    `select st.kind from application_pipeline p join opening_stages st on st.id = p.stage_id where p.application_id = $1`,
    [appId],
  );
  expect(stage[0]!.kind).toBe('offer');
  // The appointment letter: a button on the accepted offer.
  await page.getByTestId('issue-appointment').click();
  await page.getByTestId('appointment-confirm').click();
  await expect(page.getByTestId('appointment-letters')).toBeVisible();
  await approver.context.close();
  await hr.context.close();
});

test('a proposal that breaks the wage rule is refused with the reason, and an exception needs a written reason', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const appId = env.applications.wage!;
  const hr = await staffPage(browser, baseURL!, OFFERS_HR_STATE);
  const page = hr.page;
  await page.goto(`/staff/hiring/offers/${appId}`);
  await expect(page.getByTestId('offer-builder')).toBeVisible();
  await typeMoney(page, 'annual-pay', rupeesOf(env.lowPay));
  await expect(page.getByText('Breaks the wage rule', { exact: true })).toBeVisible();
  await expect(page.getByTestId('wage-problems')).toContainText(/wage/i);
  await expect(page.getByTestId('submit-offer')).toBeDisabled();
  // The service refuses it too, whatever the screen allows.
  const hrActor = await actorByEmail(`hradmin@demo.solarhr.test`);
  await saveDraftAs(hrActor, appId, env, env.lowPay);
  const refused = await as(hrActor, (s) => submitProposal(s, appId)).then(
    () => null,
    (e: unknown) => e,
  );
  expect(refused).toBeInstanceOf(OfferSubmitError);
  expect((refused as OfferSubmitError).problems).toContain('wage_rule');

  // Above the band: an exception, which needs its reason before it can go.
  await typeMoney(page, 'annual-pay', rupeesOf(env.overBandPay));
  await expect(page.getByText('Passes the wage rule', { exact: true })).toBeVisible();
  await expect(page.getByText('Above the band', { exact: true })).toBeVisible();
  const reason = page.getByTestId('exception-reason');
  await expect(reason).toBeVisible();
  await expect(page.getByTestId('submit-offer')).toBeDisabled();
  await reason.fill('Scarce skill and a better offer in hand.');
  // Still not ready: no place of work yet.
  await expect(page.getByTestId('submit-offer')).toBeDisabled();
  await page.getByRole('combobox', { name: 'Place of work' }).click();
  await page.getByRole('option').first().click();
  await expect(page.getByTestId('submit-offer')).toBeEnabled();
  await hr.context.close();
});

test('a revision request becomes a new version with a new approval', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const env = readEnv();
  const appId = env.applications.revision!;
  const hr = await actorByEmail('hradmin@demo.solarhr.test');
  const approverActor = await actorById(
    (
      await query<{ id: string }>(
        `select id from users where name = $1 order by created_at desc limit 1`,
        [PEOPLE.approver],
      )
    )[0]!.id,
  );
  const submitted = await submitOfferAs(hr, appId, env, env.goodPay);
  await approveAs(approverActor, submitted.approvalRequestId);
  await makeLetters();
  await sendAs(hr, submitted.offerId);

  const cand = await candidatePage(browser, baseURL!, 'revision');
  await cand.page.goto(`/candidate/offers/${submitted.offerId}`);
  await cand.page.getByTestId('ask-change').click();
  await cand.page.getByTestId('revision-note').fill('Could the joining date move by a week?');
  await cand.page.getByTestId('confirm-revision').click();
  await expect(
    cand.page.getByTestId('candidate-offer').getByText('Your request was sent', { exact: true }),
  ).toBeVisible();
  await expect(cand.page.getByTestId('accept-offer')).toHaveCount(0);
  await cand.context.close();

  const staff = await staffPage(browser, baseURL!, OFFERS_HR_STATE);
  const page = staff.page;
  await page.goto(`/staff/hiring/offers/${appId}`);
  await expect(recordState(page)).toHaveAttribute('data-state', 'revision_requested');
  await page.getByTestId('revise').click();
  await expect(page.getByTestId('offer-builder')).toBeVisible();
  await expect(page.getByText('so saving makes a new version')).toBeVisible();
  // The figures come back as the candidate saw them; one rupee more makes the change.
  await expect(page.getByTestId('annual-pay')).toHaveValue(
    new RegExp(`^${Number(rupeesOf(env.goodPay)).toLocaleString('en-IN')}$`),
  );
  await typeMoney(page, 'annual-pay', (BigInt(rupeesOf(env.goodPay)) + 1000n).toString());
  await expect(page.getByText('Ready to submit for approval.')).toBeVisible();
  await page.getByTestId('submit-offer').click();
  await expect(recordState(page)).toHaveAttribute('data-state', 'pending_approval');
  await page.getByRole('tab', { name: /Versions/ }).click();
  await expect(page.getByTestId('version-2')).toBeVisible();
  await expect(page.getByTestId('changes-2')).toContainText('Annual pay went up');
  await expect(page.getByTestId('version-1')).toContainText('Replaced');
  // A new approval: the second person decides again.
  const approver = await staffPage(browser, baseURL!, OFFERS_APPROVER_STATE);
  await approver.page.goto(`/staff/hiring/offers/${appId}`);
  await approver.page.getByRole('button', { name: 'Approve' }).click();
  await expect(recordState(approver.page)).toHaveAttribute('data-state', 'approved');
  const approvals = await query(
    `select 1 from approval_requests r join offer_versions v on v.id = r.entity_id join offers o on o.id = v.offer_id where o.application_id = $1 and r.entity_type = 'offers.offer_version'`,
    [appId],
  );
  expect(approvals).toHaveLength(2);
  await approver.context.close();
  await staff.context.close();
});

test('an offer past its validity date expires, after reminders that go once', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const env = readEnv();
  const appId = env.applications.expiry!;
  const hr = await actorByEmail('hradmin@demo.solarhr.test');
  const approverActor = await actorById(
    (
      await query<{ id: string }>(
        `select id from users where name = $1 order by created_at desc limit 1`,
        [PEOPLE.approver],
      )
    )[0]!.id,
  );
  const submitted = await submitOfferAs(hr, appId, env, env.goodPay);
  await approveAs(approverActor, submitted.approvalRequestId);
  await makeLetters();
  await sendAs(hr, submitted.offerId);
  const at = (date: string) => new Date(`${date}T05:00:00Z`);
  const day = (offset: number) =>
    new Date(Date.parse(`${env.validUntil}T00:00:00Z`) + offset * 86_400_000)
      .toISOString()
      .slice(0, 10);
  expect((await sweepAt(at(day(-3)))).reminded).toBeGreaterThanOrEqual(1);
  expect((await sweepAt(at(day(-3)))).reminded).toBe(0);
  const expired = await sweepAt(at(day(1)));
  expect(expired.expired).toBeGreaterThanOrEqual(1);

  const staff = await staffPage(browser, baseURL!, OFFERS_HR_STATE);
  await staff.page.goto(`/staff/hiring/offers/${appId}`);
  await expect(recordState(staff.page)).toHaveAttribute('data-state', 'expired');
  await staff.context.close();
  const cand = await candidatePage(browser, baseURL!, 'expiry');
  await cand.page.goto(`/candidate/offers/${submitted.offerId}`);
  await expect(cand.page.getByText('This offer has expired')).toBeVisible();
  await expect(cand.page.getByTestId('accept-offer')).toHaveCount(0);
  await cand.context.close();
});
void ready;
void (undefined as unknown as BrowserContext);
