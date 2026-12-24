import { expect, test } from '@playwright/test';
import { APPROVER_STATE, ASHA_STATE, BALA_STATE, FAMILY, HOSPITAL, HR_STATE } from './env';
import { open, session } from './helpers';
import { closeBenefitsDb, readIds } from './support';

/*
 * The story of the brief, on screen, once at 1440 px (Asha) and once at 360 px (Bala): the employee
 * enrols with a spouse from their family list and a proof, seeing their own share before sending; a
 * second HR person approves; the employee sees who is covered and what they pay; HR makes the insurer's
 * list of the two additions and downloads it; the employee records a claim and HR moves it on.
 */
test.afterAll(async () => {
  await closeBenefitsDb();
});

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('an employee enrols with a dependant, HR approves, sends the list and follows a claim', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(400_000);
  const phone = info.project.name.endsWith('phone');
  const width = phone ? { width: 360, height: 780 } : { width: 1440, height: 900 };
  const who = phone ? ('bala' as const) : ('asha' as const);
  const family = FAMILY[who];
  const ids = readIds();
  const employee = await session(browser, baseURL!, phone ? BALA_STATE : ASHA_STATE, width);

  await test.step('the employee enrols with their spouse and sees the share first', async () => {
    await open(employee.page, '/staff/me/benefits');
    await employee.page.getByTestId('enrol-link').first().click();
    await expect(employee.page.getByText('Who should be covered?')).toBeVisible();
    await expect(employee.page.getByTestId('monthly-share')).toHaveText('₹200');
    await employee.page.getByTestId('add-dependant').click();
    await employee.page.getByRole('button', { name: family.fullName }).click();
    await employee.page
      .getByTestId('proof-upload')
      .locator('input[type="file"]')
      .setInputFiles({ name: 'marriage.png', mimeType: 'image/png', buffer: PNG });
    await expect(employee.page.getByText('Added marriage.png')).toBeVisible();
    await employee.page.getByTestId('dependant-save').click();
    await expect(employee.page.getByTestId('monthly-share')).toHaveText('₹500');
    await expect(employee.page.getByTestId('annual-share')).toHaveText('₹6,000 a year');
    await employee.page.getByTestId('wizard-next').click();
    await expect(employee.page.getByTestId('share-line')).toHaveCount(2);
    await expect(employee.page.getByTestId('share-line').nth(1)).toContainText('₹3,600 a year');
    await employee.page.getByTestId('wizard-next').click();
    await expect(
      employee.page.getByText(/₹500 a month is taken from your pay from .* once HR approves/),
    ).toBeVisible();
    await employee.page.getByTestId('wizard-submit').click();
    await expect(employee.page.getByText('Sent for approval').first()).toBeVisible();
    await expect(employee.page.getByText('Waiting for approval').first()).toBeVisible();
  });

  await test.step('a second HR person approves', async () => {
    const approver = await session(browser, baseURL!, APPROVER_STATE, width);
    await open(approver.page, '/staff/benefits/enrolments');
    await approver.page
      .getByTestId('enrolment-row')
      .getByRole('link', { name: new RegExp(phone ? 'Bala Menon' : 'Asha Pillai') })
      .click();
    await expect(approver.page.getByTestId('enrolment-share')).toHaveText('₹6,000 a year');
    await expect(approver.page.getByTestId('line')).toHaveCount(2);
    await approver.page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(
      approver.page.locator('[data-testid="enrolment-status"][data-status="approved"]'),
    ).toBeVisible();
    await approver.context.close();
  });

  await test.step('the employee sees who is covered and what they pay', async () => {
    await open(employee.page, '/staff/me/benefits');
    await expect(employee.page.getByTestId('covered-member')).toHaveCount(2);
    await expect(employee.page.getByText(family.fullName).first()).toBeVisible();
    await expect(employee.page.getByTestId('my-share')).toContainText(
      'You pay ₹500 a month (₹6,000 a year)',
    );
  });

  await test.step('HR makes the insurer list of the two additions', async () => {
    const hr = await session(browser, baseURL!, HR_STATE, width);
    await open(hr.page, '/staff/benefits/exports');
    await expect(hr.page.getByTestId('pending-line')).toHaveCount(2);
    await expect(hr.page.getByTestId('pending-line').first()).toContainText('Add');
    await expect(hr.page.getByTestId('pending-line').first()).toContainText('₹5,00,000');
    const download = hr.page.waitForEvent('download');
    await hr.page.getByTestId('make-list').click();
    expect((await download).suggestedFilename()).toMatch(/^endorsement-DM-BROWSER-1-\d+\.xlsx$/);
    await expect(hr.page.getByText('List made: 2 added, 0 deleted').first()).toBeVisible();
    await expect(hr.page.getByTestId('pending-line')).toHaveCount(0);
    await hr.context.close();
  });

  await test.step('the employee records a claim, and HR moves it on', async () => {
    await open(employee.page, '/staff/me/benefits');
    await employee.page.getByTestId('record-claim').click();
    await employee.page.getByRole('combobox', { name: 'Who was treated' }).click();
    await employee.page.getByRole('option', { name: new RegExp(family.fullName) }).click();
    await employee.page.getByTestId('claim-hospital').fill(HOSPITAL);
    await employee.page.getByTestId('claim-amount').fill('25000');
    await employee.page.getByTestId('claim-amount').blur();
    await employee.page.getByTestId('claim-submit').click();
    await expect(employee.page.getByText('Claim recorded').first()).toBeVisible();
    await expect(employee.page.getByTestId('claim')).toContainText('Claimed ₹25,000');

    const hr = await session(browser, baseURL!, HR_STATE, width);
    await open(hr.page, '/staff/benefits/claims');
    const mine = hr.page.getByTestId('claim').filter({ hasText: family.fullName });
    await mine.getByTestId('claim-add-step').click();
    await hr.page.getByRole('combobox', { name: 'New status' }).click();
    await hr.page.getByRole('option', { name: 'Submitted', exact: true }).click();
    await hr.page.getByTestId('step-submit').click();
    await expect(hr.page.getByText('Claim updated').first()).toBeVisible();
    await expect(mine.getByTestId('claim-step')).toHaveCount(2);
    await hr.context.close();

    await open(employee.page, '/staff/me/benefits');
    await expect(
      employee.page.locator('[data-testid="claim-status"][data-status="submitted"]'),
    ).toContainText('Submitted');
  });

  expect(ids.policyId).toBeTruthy();
  await employee.context.close();
});
