import { readFileSync } from 'node:fs';
import { expect, expectNoAxeViolations, test, type Page } from '../auth/fixtures';
import { ASHA_STATE, IDS_FILE, MAKER_STATE, NOW, VIEWER_STATE } from './env';
import { expectNoRawKeys, open, session } from './helpers';
import {
  closeOutputsDb,
  drawSlipInCompanyLayout,
  pinClocks,
  removeCompanyLayout,
  slipId,
  type OutputsIds,
  type OutputsLogins,
} from './support';

/*
 * The layout screen: payroll sets out a payslip of the company's own, sees it drawn on invented
 * people, sends it for approval, and the HR administrator sees the same preview and turns it down,
 * so no layout is left in force for the other checks. The same screen at 360 px only reads. An
 * employee then opens a payslip drawn in an approved layout (put back afterwards).
 */

const SCREEN = '/staff/payroll/settings/documents';

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

const paper = (page: Page) => page.frameLocator('[data-testid="preview"] iframe').locator('body');

test('a company’s own payslip is set out and previewed', async ({ browser, baseURL, viewport }) => {
  const phone = (viewport?.width ?? 1440) < 500;
  const maker = await session(browser, baseURL!, MAKER_STATE, viewport!);
  const { page } = maker;
  await open(page, SCREEN);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('layouts');
  await page.getByRole('radio', { name: 'Our own' }).click();
  await expect(page.getByTestId('header-rows')).toBeVisible();
  await expect(page.getByTestId('earning-rows').getByTestId('row').first()).toBeVisible();
  await noSideScroll(page);
  await expectNoRawKeys(page, 'layout screen');
  await expectNoAxeViolations(page, 'layout screen');

  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(paper(page)).toContainText('Staff details');
  await expect(paper(page)).toContainText('SALARY SLIP');
  await expect(paper(page)).toContainText('In hand (A less B)');
  await noSideScroll(page);

  for (const [document, words] of [
    ['Register', 'Pay sheet for'],
    ['Settlement', 'SETTLEMENT ON LEAVING'],
  ] as const) {
    await page.getByRole('radio', { name: document }).click();
    await page.getByRole('radio', { name: 'Our own' }).click();
    await page.getByRole('button', { name: 'Show preview' }).click();
    await expect(paper(page)).toContainText(words);
    await noSideScroll(page);
  }

  if (phone) return maker.context.close();

  await page.getByRole('radio', { name: 'Payslip' }).click();
  await page.getByRole('radio', { name: 'Our own' }).click();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  const waiting = page.getByTestId('waiting-layout');
  await expect(waiting).toHaveCount(1);
  // The maker is told why they cannot approve it.
  await expect(waiting).toContainText('A second person has to approve it');

  const approver = await session(browser, baseURL!, VIEWER_STATE);
  await open(approver.page, SCREEN);
  const theirs = approver.page.getByTestId('waiting-layout');
  await theirs.getByRole('button', { name: 'Preview the proposed layout' }).click();
  await expect(paper(approver.page)).toContainText('Staff details');
  await theirs.getByRole('button', { name: 'Reject' }).click();
  const dialog = approver.page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Keep the standard payslip for now.');
  await dialog.getByRole('button', { name: /reject/i }).click();
  await expect(approver.page.getByTestId('waiting-layout')).toHaveCount(0);
  await expect(approver.page.getByTestId('history')).toContainText('Rejected');
  await expect(approver.page.getByText('The standard layout is in force today.')).toBeVisible();
  await approver.context.close();
  await maker.context.close();
});

test('an employee sees the company’s payslip on screen, and Print prints that page', async ({
  browser,
  baseURL,
  viewport,
}) => {
  const ids = JSON.parse(readFileSync(IDS_FILE, 'utf8')) as OutputsIds & { logins: OutputsLogins };
  const slip = await slipId(ids.runs.aug, ids.persons.asha);
  pinClocks(new Date(NOW));
  try {
    await drawSlipInCompanyLayout(ids.logins, ids.entityId, slip);
    const asha = await session(browser, baseURL!, ASHA_STATE, viewport!);
    const { page } = asha;
    await open(page, `/staff/me/payslips/${slip}`);
    const shown = page.frameLocator('[data-testid="payslip-paper"] iframe').locator('body');
    await expect(shown).toContainText('Staff details');
    await expect(shown).toContainText('In hand (A less B)');
    await expect(page.getByTestId('payslip-sheet')).toHaveCount(0);
    await noSideScroll(page);

    // Which window is asked to print, and what it holds.
    await page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>(
        '[data-testid="payslip-paper"] iframe',
      )!.contentWindow!;
      const note = (what: string) => (document.body.dataset.printed = what);
      frame.print = () => note(frame.document.body.innerText);
      window.print = () => note('the app around the slip');
    });
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-printed', /staff details/i);
    await asha.context.close();
  } finally {
    await removeCompanyLayout(ids.logins, ids.entityId, slip);
    pinClocks(null);
    await closeOutputsDb();
  }
});

test('the logo of a legal entity has its own tab', async ({ browser, baseURL, viewport }) => {
  const hr = await session(browser, baseURL!, VIEWER_STATE, viewport!);
  await open(hr.page, '/staff/settings/company');
  // A table row at 1440 px, a card at 360: the entity's name opens it in both.
  await hr.page
    .getByText('Demo Helios Engineering Private Limited')
    .filter({ visible: true })
    .first()
    .click();
  await hr.page.getByRole('tab', { name: 'Logo and letterhead' }).click();
  await expect(hr.page.getByTestId('branding-logo')).toBeVisible();
  await expect(hr.page.getByTestId('branding-letterhead')).toBeVisible();
  await noSideScroll(hr.page);
  await expectNoRawKeys(hr.page, 'logo tab');
  await expectNoAxeViolations(hr.page, 'logo tab');
  await hr.context.close();
});
