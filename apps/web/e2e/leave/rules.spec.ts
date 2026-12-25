import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Browser, BrowserContext } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { pickDateAnywhere } from '../shared/pick-date';
import { EMPLOYEE_STATE, HR2_STATE, HR_STATE, NOW, PEOPLE } from './env';
import {
  closeRulesDb,
  createRulesType,
  creditDays,
  linkLogin,
  removeRulesType,
  typeName,
} from './rules-support';
import { setLeaveClock } from './support';

/*
 * The company's rules on screen, at the project's width (1440 and 360): a request a rule refuses says
 * the rule and what would be allowed, HR reads and changes a type's rules, and the year end is
 * proposed, sent on and approved by a second person. The leave type is made here and removed again.
 * The server's leave clock is Thursday 14 March 2030. No pictures are compared.
 */

test.describe.configure({ mode: 'serial' });

let tag = 'D';
let typeId = '';
let restoreLogin: (() => Promise<void>) | undefined;

const own = async (browser: Browser, state: string, width: number): Promise<BrowserContext> =>
  browser.newContext({
    storageState: state,
    viewport: { width, height: width < 500 ? 780 : 900 },
    locale: 'en-GB',
    reducedMotion: 'reduce',
  });

test.beforeAll(async () => {
  tag = test.info().project.name.endsWith('phone') ? 'P' : 'D';
  setLeaveClock(NOW);
  await removeRulesType(tag);
  typeId = await createRulesType(tag, {
    notice: [{ moreThanDays: 0, amount: 7, unit: 'days' }],
    yearEnd: { mode: 'carry', capDays: 2, excess: 'lapse' },
  });
  const ids = JSON.parse(readFileSync(`${dirname(HR_STATE)}/ids.json`, 'utf8')) as {
    employeeId: string;
    otherId: string;
  };
  await creditDays(typeId, ids.employeeId, 5000);
  // The second approver holds a balance of their own, so that it has to be passed on.
  await creditDays(typeId, ids.otherId, 5000);
  restoreLogin = await linkLogin(PEOPLE.hr2, ids.otherId);
});

// The clock stays pinned: the story that follows reads it, and the group's teardown puts it back.
test.afterAll(async () => {
  await restoreLogin?.();
  await removeRulesType(tag);
  await closeRulesDb();
});

test('a request a rule refuses says the rule and what would be allowed', async ({
  browser,
  viewport,
}) => {
  for (const theme of ['light', 'dark'] as const) {
    const context = await own(browser, EMPLOYEE_STATE, viewport!.width);
    const page = await context.newPage();
    await setTheme(page, theme);
    await page.goto('/staff/leave');
    await page.getByTestId('apply-leave').click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('combobox', { name: 'Type of leave' }).click();
    await page.getByRole('option', { name: new RegExp(typeName(tag)) }).click();
    await pickDateAnywhere(page, sheet.getByLabel('From'), '2030-03-18');
    await expect(sheet.getByTestId('refusal')).toContainText(
      'Ask at least 7 calendar days ahead. The earliest first day you can ask for now is 21 Mar 2030.',
    );
    await sheet.getByLabel('Reason').fill('A family matter');
    await expect(sheet.getByTestId('send-leave')).toBeDisabled();
    await expectNoAxeViolations(page, `apply-refused-${theme}`);
    await context.close();
  }
});

test('HR reads and changes the rules of a type', async ({ browser, viewport }) => {
  const context = await own(browser, HR_STATE, viewport!.width);
  const page = await context.newPage();
  await page.goto('/staff/leave/types');
  await page.getByText(typeName(tag), { exact: true }).locator('visible=true').first().click();
  const sheet = page.getByRole('dialog');
  const rules = sheet.getByTestId('type-rules');
  await expect(rules.getByLabel('Notice', { exact: true })).toHaveValue('7');
  // A rule that changes no days and no approver is saved at once.
  const joined = rules.getByRole('switch', { name: 'Longest stretch counts joined requests' });
  await joined.focus();
  await page.keyboard.press('Space');
  await expect(joined).toBeChecked();
  await expectNoAxeViolations(page, 'type-rules');
  await sheet.getByTestId('save-type').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Leave type saved').first()).toBeVisible();
  await page.goto('/staff/leave/settings');
  await expect(page.getByRole('heading', { name: 'Leave settings' })).toBeVisible();
  await expect(page.getByTestId('postings')).toBeAttached();
  await expectNoAxeViolations(page, 'leave-settings');
  await context.close();
});

test('the year end is proposed, sent on and approved by a second person', async ({
  browser,
  viewport,
}) => {
  const maker = await own(browser, HR_STATE, viewport!.width);
  const page = await maker.newPage();
  await page.goto('/staff/leave/year-end');
  await page.getByTestId('propose-year-end').focus();
  await page.keyboard.press('Enter');
  const run = page.getByTestId('year-end-run').filter({ hasText: 'To review' });
  await expect(run).toContainText(`${PEOPLE.employee} · ${typeName(tag)}`);
  await expect(run).toContainText('Had 5; carries 2, lapses 3, paid 0');
  await expectNoAxeViolations(page, 'year-end');
  await run.getByTestId('submit-year-end').focus();
  await page.keyboard.press('Enter');
  const waiting = page.getByTestId('year-end-run').filter({ hasText: 'Waiting for approval' });
  await expect(waiting).toBeVisible();
  await expect(waiting.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
  await maker.close();

  const checker = await own(browser, HR2_STATE, viewport!.width);
  const second = await checker.newPage();
  await setTheme(second, 'dark');
  await second.goto('/staff/leave/year-end');
  await expectNoAxeViolations(second, 'year-end-dark');
  await second
    .getByTestId('year-end-run')
    .filter({ hasText: 'Waiting for approval' })
    .getByRole('button', { name: /^Approve/ })
    .click();
  await expect(
    second.getByTestId('year-end-run').filter({ hasText: `${PEOPLE.employee} · ${typeName(tag)}` }),
  ).toContainText('Approved');
  await checker.close();

  // The approver's own balance is sent on, and the sender approves it.
  const back = await own(browser, HR_STATE, viewport!.width);
  const last = await back.newPage();
  await last.goto('/staff/leave/year-end');
  const passedOn = last.getByTestId('year-end-run').filter({ hasText: 'Waiting for approval' });
  await expect(passedOn).toContainText(`${PEOPLE.other} · ${typeName(tag)}`);
  await passedOn.getByRole('button', { name: /^Approve/ }).click();
  await expect(passedOn).toHaveCount(0);
  await back.close();
});
