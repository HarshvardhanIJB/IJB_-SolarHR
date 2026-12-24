import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, hydrated, settle, test } from '../auth/fixtures';
import { ASHA_STATE, BALA_STATE, LEAD_STATE } from './env';

/*
 * The story of one finished week, at 1440 px (Asha) and at 360 px (Bala): logged, submitted, sent
 * back with a reason, corrected, approved, and then seen in the report of hours. The dates are the
 * server's own (last week), so the story holds on any day.
 */

const ALPHA = /Demo Site Alpha/;

async function open(page: Page, path: string) {
  await page.goto(path);
  await hydrated(page);
}

/** axe reads colours as they are: wait for the rows and sheets to finish fading in first. */
async function checkAccessibility(page: Page, name: string) {
  await settle(page);
  await expectNoAxeViolations(page, name);
}

/** Types the hours into whatever can be typed: every day on a wide screen, one day on a phone. */
async function fillHours(page: Page, value: string) {
  const inputs = page.locator('[data-testid="week-grid"] input[data-cell^="0|"]');
  await expect(inputs.first()).toBeVisible();
  for (const input of await inputs.all()) await input.fill(value);
}

test('a week is logged, sent back, approved and reported', async ({ browser }, info) => {
  test.setTimeout(420_000);
  const phone = info.project.name.endsWith('phone');
  const name = phone ? 'Bala Menon Demo-Close' : 'Asha Pillai Demo-Close';

  const own = await browser.newContext({ storageState: phone ? BALA_STATE : ASHA_STATE });
  const staff = await own.newPage();
  const boss = await browser.newContext({ storageState: LEAD_STATE });
  const lead = await boss.newPage();

  await test.step('the week is filled and submitted', async () => {
    await open(staff, '/staff/timesheets');
    await expect(staff.getByRole('heading', { name: 'My timesheet', level: 1 })).toBeVisible();
    await staff.getByRole('button', { name: 'Previous week' }).click();
    await expect(staff.getByTestId('week-status')).toHaveText('Not started');
    await staff.getByRole('button', { name: 'Add', exact: true }).click();
    await fillHours(staff, '7.5');
    await checkAccessibility(staff, 'my timesheet');

    if (!phone) {
      // The keyboard: Tab goes to the next day, the arrows move between the projects of a day.
      await staff.getByRole('combobox', { name: 'Add a project' }).click();
      await staff.getByRole('option', { name: /Demo Site Beta/ }).click();
      await staff.getByRole('button', { name: 'Add', exact: true }).click();
      const first = staff.locator('input[data-cell^="0|"]').first();
      await first.focus();
      await staff.keyboard.press('ArrowDown');
      await expect(staff.locator('input[data-cell^="1|"]').first()).toBeFocused();
      await staff.keyboard.press('ArrowUp');
      await expect(first).toBeFocused();
      await staff.keyboard.press('Tab');
      await expect(staff.locator('input[data-cell^="0|"]').nth(1)).toBeFocused();
    }

    await staff.getByRole('button', { name: 'Save draft' }).click();
    await expect(staff.getByText('Draft saved')).toBeVisible();
    await expect(staff.getByTestId('week-status')).toHaveText('Draft');
    await staff.getByRole('button', { name: 'Submit week' }).click();
    await expect(staff.getByTestId('week-status')).toHaveText('Waiting for approval');
    await expect(staff.locator('[data-testid="week-grid"] input[data-cell]')).toHaveCount(0);
  });

  await test.step('the manager is told on the home page and sends it back', async () => {
    await open(lead, '/staff');
    await expect(lead.getByTestId('need-approvals').filter({ hasText: 'timesheet' })).toBeVisible();
    await open(lead, '/staff/timesheets/approvals');
    await expect(lead.getByRole('heading', { name: 'Team timesheets', level: 1 })).toBeVisible();
    const waiting = lead.getByTestId('waiting-week').filter({ hasText: name });
    await expect(waiting).toBeVisible();
    await checkAccessibility(lead, 'team timesheets');
    await waiting.locator('xpath=..').getByRole('link', { name: 'Open' }).click();
    await expect(lead.getByRole('heading', { level: 1 })).toContainText(name);
    await checkAccessibility(lead, 'a week under review');
    await lead.getByRole('button', { name: 'Send back' }).click();
    await lead.getByLabel('What should change').fill('Add the site visit');
    await lead.getByRole('dialog').getByRole('button', { name: 'Send back' }).click();
    await expect(lead.getByTestId('week-status')).toHaveText('Sent back');
  });

  await test.step('the reason is shown and the week goes again', async () => {
    await open(staff, '/staff/timesheets');
    await staff.getByRole('button', { name: 'Previous week' }).click();
    await expect(staff.getByTestId('sent-back-reason')).toHaveText('Add the site visit');
    await fillHours(staff, '8');
    await staff.getByRole('button', { name: 'Submit week' }).click();
    await expect(staff.getByTestId('week-status')).toHaveText('Waiting for approval');
  });

  await test.step('the manager approves it, and it is locked', async () => {
    await open(lead, '/staff/timesheets/approvals');
    const waiting = lead.getByTestId('waiting-week').filter({ hasText: name });
    await waiting.locator('xpath=..').getByRole('link', { name: 'Open' }).click();
    await lead.getByRole('button', { name: 'Approve' }).click();
    await expect(lead.getByTestId('week-status')).toHaveText('Approved');

    await open(staff, '/staff/timesheets');
    await staff.getByRole('button', { name: 'Previous week' }).click();
    await expect(staff.getByTestId('week-status')).toHaveText('Approved');
    await expect(staff.getByText('This week is locked.')).toBeVisible();
    await expect(staff.locator('[data-testid="week-grid"] input')).toHaveCount(0);
    await expect(staff.getByRole('button', { name: 'Correct this week' })).toBeVisible();
  });

  await test.step('the hours are in the report and the spreadsheet', async () => {
    await open(lead, '/staff/timesheets/reports');
    await expect(
      lead.getByRole('heading', { name: 'Where the hours went', level: 1 }),
    ).toBeVisible();
    await expect(lead.getByTestId('by-project')).toContainText(ALPHA);
    await expect(lead.getByTestId('by-person')).toContainText(name);
    await expect(lead.getByText('Utilisation', { exact: true }).first()).toBeVisible();
    await checkAccessibility(lead, 'where the hours went');
    const download = lead.waitForEvent('download');
    await lead.getByRole('button', { name: 'Export to Excel' }).click();
    expect((await download).suggestedFilename()).toContain('timesheet-hours');
  });

  await own.close();
  await boss.close();
});
