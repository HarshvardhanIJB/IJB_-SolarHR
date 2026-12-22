import { expect, test } from '../auth/fixtures';
import { randomPhone } from '../auth/db';
import { latestOtp, otpCount } from '../auth/otp';
import { typeCode } from '../auth/flows';
import { closeWithEscape, openChart, searchSeat } from '../org-chart/helpers';
import { closeHiringDb, lendSeat, query, restoreHiringSeed } from './support';
import { axeBothThemes, ready, staffSession, visitor } from './session';
import { resumePdf } from './files';

/*
 * The whole hiring path in one story: a vacant seat on the org chart becomes a requisition; the
 * department head, HR and (the seat is grade L3) a director approve as different people; HR makes
 * and publishes the opening; a signed-out visitor opens its address, verifies a phone on a 360 px
 * viewport and applies with a resume; the application shows up on the opening for HR, who was told.
 */

test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await restoreHiringSeed();
  await closeHiringDb();
});

test('vacant seat → requisition → three approvals → published opening → candidate applies on a phone', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(480_000);
  await restoreHiringSeed();

  const maker = await staffSession(browser, baseURL!, 'Maya Demo-Maker', 'hr_admin');
  const head = await staffSession(browser, baseURL!, 'Dara Demo-Head', 'director');
  const hr = await staffSession(browser, baseURL!, 'Hema Demo-Reviewer', 'hr_admin');
  const director = await staffSession(browser, baseURL!, 'Dev Demo-Director', 'director');
  // The Procurement head seat is vacant, so the department-head step passes to the CEO's seat.
  await lendSeat(head.staff.id, 'POS-0001');

  // ── 1. From the chart: hire for the vacant Procurement Manager seat ───────────────────────────
  await openChart(maker.page, { view: 'chart' });
  await searchSeat(maker.page, 'Procurement Manager (Vacant)', /Procurement Manager \(Vacant\)/);
  const seatCard = maker.page.locator('[role="treeitem"][data-vacant]:focus');
  await expect(seatCard).toBeVisible();
  await seatCard.getByRole('button', { name: /^Hire/ }).click();
  const sheet = maker.page.getByRole('dialog', { name: 'Requisition draft' });
  await expect(sheet.getByTestId('requisition-draft')).toContainText('L3');
  await sheet.getByRole('button', { name: 'Continue to requisition' }).click();
  await expect(maker.page).toHaveURL(/\/staff\/hiring\/requisitions\/[0-9a-f-]{36}\/edit$/);
  const requisitionId = maker.page.url().match(/requisitions\/([0-9a-f-]{36})/)![1]!;

  // ── 2. The wizard, pre-filled from the seat ───────────────────────────────────────────────────
  const wizard = maker.page;
  await expect(wizard.getByRole('heading', { name: 'Reason', exact: true })).toBeVisible();
  const summary = wizard.getByTestId('wizard-summary');
  await expect(summary).toContainText('Procurement Manager');
  await expect(summary).toContainText('Procurement');
  await expect(summary).toContainText('L3');
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('heading', { name: 'Budget and timing' })).toBeVisible();
  await wizard.getByLabel('Lowest per year').fill('1200000');
  await wizard.getByLabel(/Highest per year/).fill('1800000');
  // The summary follows what is typed.
  await expect(summary).toContainText('12 L');
  await expect(summary).toContainText('18 L');
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('heading', { name: 'People', exact: true })).toBeVisible();
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('heading', { name: 'Why this hire' })).toBeVisible();
  await wizard
    .getByLabel(/Justification/)
    .fill('Procurement has been running without a manager and purchase orders are late.');
  await wizard.getByRole('button', { name: 'Continue' }).click();
  await expect(wizard.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
  await wizard.getByRole('button', { name: 'Send for approval' }).click();
  await expect(maker.page).toHaveURL(new RegExp(`/staff/hiring/requisitions/${requisitionId}$`));
  await expect(maker.page.getByTestId('requisition-state')).toHaveText('Waiting for approval');

  // The maker cannot approve their own requisition: no decision, and the screen says why.
  await expect(maker.page.getByTestId('maker-cannot-approve')).toContainText(
    'Someone else has to approve it',
  );
  await expect(maker.page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);

  await axeBothThemes(maker.page, 'requisition record waiting for approval');

  // ── 3. Department head, HR, director: three different people ──────────────────────────────────
  const decide = async (who: typeof head, expectNext: string) => {
    await who.page.goto(`/staff/hiring/requisitions/${requisitionId}`);
    await expect(who.page.getByTestId('requisition-approval')).toBeVisible();
    if (who === head) await axeBothThemes(who.page, 'decision bar');
    await who.page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(who.page.getByText('Approved').first()).toBeVisible();
    await expect(who.page.getByTestId('requisition-state')).toHaveText(expectNext);
  };
  await decide(head, 'Waiting for approval');
  await decide(hr, 'Waiting for approval'); // L3 is a senior grade: the director step still applies
  await decide(director, 'Approved');

  // ── 4. The opening ────────────────────────────────────────────────────────────────────────────
  await maker.page.reload();
  await ready(maker.page);
  await expect(maker.page.getByTestId('requisition-state')).toHaveText('Approved');
  await maker.page.getByRole('button', { name: 'Create opening' }).click();
  await expect(maker.page).toHaveURL(/\/staff\/hiring\/openings\/[0-9a-f-]{36}$/);
  const openingUrl = maker.page.url();
  await expect(maker.page.getByTestId('opening-status')).toHaveText('Draft');
  // Not complete yet: the page says what is missing and Publish is not available.
  await expect(maker.page.getByRole('button', { name: 'Publish', exact: true })).toBeDisabled();
  await maker.page
    .getByLabel(/Short summary/)
    .fill('Run purchasing for solar projects across Gujarat and Maharashtra.');
  await maker.page.getByRole('combobox', { name: 'From the library' }).click();
  await maker.page.getByRole('option', { name: /Site Engineer · v1/ }).click();
  await maker.page.getByRole('button', { name: 'Use this version' }).click();
  await expect(maker.page.getByText('Job description updated').first()).toBeVisible();
  await maker.page.getByTestId('save-opening').click();
  await expect(maker.page.getByText('Saved').first()).toBeVisible();
  const publish = maker.page.getByRole('button', { name: 'Publish', exact: true });
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(maker.page.getByTestId('opening-status')).toHaveText('Published');

  await maker.page.getByRole('tab', { name: 'Links' }).click();
  const address = (await maker.page.locator('code').first().textContent())!.trim();
  expect(address).toMatch(/^\/careers\/procurement-manager-[a-z0-9]{4}$/);

  // ── 5. A visitor opens the link signed out; nothing internal is shown ─────────────────────────
  const guest = await visitor(browser, baseURL!);
  const page = guest.page;
  await page.goto(address);
  await ready(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Procurement Manager' })).toBeVisible();
  await expect(page.getByText('Run purchasing for solar projects')).toBeVisible();
  const html = await page.content();
  expect(html).not.toMatch(/1200000|1800000|18,00,000|12,00,000|REQ\/DHE|POS-0010/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);

  // ── 6. Apply: verify the phone, then the wizard, one step per screen ──────────────────────────
  await page.getByRole('link', { name: 'Apply now' }).click();
  await expect(page).toHaveURL(/\/candidate\/sign-in\?next=%2Fcareers%2Fprocurement-manager/, {
    timeout: 60_000,
  });
  const phone = randomPhone();
  const before = await otpCount(phone, 'verify');
  await page.getByLabel('Mobile number').fill(phone.slice(3));
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await typeCode(page, await latestOtp(phone, 'verify', before));
  // The first visit compiles the application page (slow in development).
  await expect(page).toHaveURL(new RegExp(`${address}/apply$`), { timeout: 90_000 });
  await ready(page);

  await expect(page.getByRole('heading', { name: 'Your details' })).toBeVisible();
  await expect(page.getByText('Phone verified')).toBeVisible();
  await page.getByLabel('Full name').fill('Chitra Demo-Applicant');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Your experience' })).toBeVisible();
  await page.getByLabel('Total experience (years)').fill('7');
  await page.getByLabel('Where do you live now?').fill('Pune');
  await page.getByLabel('Notice period (days)').fill('30');
  await page.getByRole('radio', { name: 'Yes' }).click();
  await page.getByLabel('How many years in solar EPC?').fill('3');
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Your resume' })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({
    name: 'chitra-resume.pdf',
    mimeType: 'application/pdf',
    buffer: resumePdf(),
  });
  await expect(page.getByText('Uploaded')).toBeVisible();
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Your consent' })).toBeVisible();
  await expect(page.getByTestId('consent-text')).toContainText('may store and use the details');
  await page.getByRole('checkbox', { name: 'I agree' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Check and submit' })).toBeVisible();
  await expect(page.getByText('Chitra Demo-Applicant').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  // The button stays inside its card (it stuck out on a 360 px phone).
  const submitBox = (await page.getByTestId('submit-application').boundingBox())!;
  const cardBox = (await page
    .getByTestId('submit-application')
    .locator('xpath=ancestor::section[1]')
    .boundingBox())!;
  expect(submitBox.x).toBeGreaterThanOrEqual(cardBox.x);
  expect(submitBox.x + submitBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
  await page.getByTestId('submit-application').click();
  await expect(page.getByTestId('application-confirmed')).toBeVisible();
  const reference = (await page.getByTestId('application-number').textContent())!;
  expect(reference).toMatch(/^APP\/\d{2}-\d{2}\/\d{5}$/);
  await axeBothThemes(page, 'application confirmation');

  // The candidate sees it under "My applications".
  await page.getByRole('link', { name: 'See my applications' }).click();
  await expect(page.getByTestId('my-applications')).toContainText('Procurement Manager');
  await expect(page.getByTestId('my-applications')).toContainText(reference);
  await axeBothThemes(page, 'my applications');

  // ── 7. HR sees it on the opening, with the resume, and was notified ───────────────────────────
  await maker.page.goto(openingUrl);
  await maker.page.getByRole('tab', { name: 'Applications' }).click();
  const list = maker.page.getByTestId('applications-list');
  await expect(list).toContainText('Chitra Demo-Applicant');
  await expect(list).toContainText(reference);
  await expect(list).toContainText('Career page');
  await axeBothThemes(maker.page, 'opening applications');
  await maker.page
    .getByRole('button', { name: 'Open the resume of Chitra Demo-Applicant' })
    .click();
  const viewer = maker.page.getByRole('dialog', { name: /Resume of Chitra Demo-Applicant/ });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole('link', { name: 'Open in a new tab' })).toBeVisible();
  await axeBothThemes(maker.page, 'resume viewer sheet', { network: false });
  await closeWithEscape(maker.page, viewer);

  const told = await query<{ user_id: string }>(
    `select user_id from notifications where event_key = 'recruitment.application.received'`,
  );
  expect(told.map((r) => r.user_id)).toContain(maker.staff.id);
  expect(told.map((r) => r.user_id)).toContain(hr.staff.id);
  const ack = await query<{ n: number }>(
    `select count(*)::int as n from notifications where event_key = 'recruitment.application.acknowledged'`,
  );
  expect(ack[0]!.n).toBeGreaterThanOrEqual(1);

  // ── 8. Sources: HR adds a walk-in through an agency, and a tracked job-board link ─────────────
  await maker.page.getByRole('button', { name: 'Add an application' }).click();
  const entry = maker.page.getByRole('dialog', { name: 'Add an application' });
  await entry.getByRole('combobox', { name: 'Source' }).click();
  await maker.page.getByRole('option', { name: 'Agency' }).click();
  await entry.getByRole('combobox', { name: /^Agency/ }).click();
  await maker.page.getByRole('option', { name: 'Demo Talent Partners (invented)' }).click();
  await expect(entry).toContainText('8.33%'); // the agency's fee terms show once chosen
  await entry.getByLabel('Full name').fill('Walter Demo-Walkin');
  await entry.getByLabel('Mobile number').fill('90000 55511');
  await entry.getByRole('checkbox', { name: /I have the person's consent/ }).click();
  await entry.getByTestId('entry-submit').click();
  await expect(list).toContainText('Walter Demo-Walkin');
  await expect(list).toContainText('Entered by staff');
  await expect(list).toContainText('Demo Talent Partners (invented)');

  await maker.page.getByRole('tab', { name: 'Links' }).click();
  await maker.page.getByLabel(/^Name/).fill('Naukri');
  await maker.page.getByRole('button', { name: 'Add link' }).click();
  await expect(maker.page.getByText('Link added').first()).toBeVisible();
  const tracked = (await maker.page
    .locator('code, .num')
    .filter({ hasText: `${address}?src=` })
    .first()
    .textContent())!;
  await page.goto(tracked.trim());
  await expect(page.getByRole('link', { name: 'Apply now' })).toHaveAttribute(
    'href',
    /\/apply\?src=[a-z0-9]{8}$/,
  );

  for (const s of [maker, head, hr, director, guest]) await s.context.close();
});
