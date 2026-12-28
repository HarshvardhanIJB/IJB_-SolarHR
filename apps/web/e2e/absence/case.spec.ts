import type { Browser, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, hydrated, setTheme, test } from '../auth/fixtures';
import { ready } from '../hiring/session';
import {
  ABSENCE_CHECKER_STATE,
  ABSENCE_HR_STATE,
  ABSENCE_PEOPLE,
  ABSENCE_PERSON_STATE,
} from './env';
import { closeAbsenceDb, makeNotices } from './support';

/*
 * The case screen of a person absent without notice: HR opens the case, prepares the first notice,
 * records that it was handed over, asks how the month is paid, and reads the case as a dated
 * trail; a second HR administrator approves the pay choice; the person reads the notice and replies from their own page. The screen is checked for
 * accessibility and sideways scroll at both widths and themes.
 */

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);
test.afterAll(closeAbsenceDb);

let caseUrl = '';

async function open(
  browser: Browser,
  baseURL: string,
  storageState: string,
  viewport = { width: 1440, height: 900 },
): Promise<Page> {
  const context = await browser.newContext({
    baseURL,
    storageState,
    viewport,
    locale: 'en-GB',
    reducedMotion: 'reduce',
  });
  return context.newPage();
}

async function sound(page: Page, name: string) {
  await ready(page);
  const text = await page.evaluate(() => document.body.innerText);
  expect(text.match(/\b(offboarding|records)\.[a-z_]+\.[a-zA-Z_]+\b/)?.[0] ?? '').toBe('');
  expect(text.match(/\berrors\.[a-z]+\./)?.[0] ?? '').toBe('');
  await expectNoAxeViolations(page, name);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${name} scrolls sideways`,
  ).toBe(true);
}

test('HR opens a case, sends the first notice and asks how the month is paid', async ({
  browser,
  baseURL,
}) => {
  const page = await open(browser, baseURL!, ABSENCE_HR_STATE);
  await page.goto('/staff/people/exits/absence');
  await hydrated(page);
  await page.getByRole('searchbox', { name: 'Find a person' }).fill('Arvind Demo-Absence');
  await page.getByTestId('person-option').filter({ hasText: ABSENCE_PEOPLE.person }).click();
  await expect(page).toHaveURL(/\/staff\/people\/exits\/absence\/[0-9a-f-]{36}$/);
  caseUrl = new URL(page.url()).pathname;

  await page.getByTestId('prepare-notice').click();
  await expect(page.getByTestId('notice')).toContainText('Being made');
  expect(await makeNotices()).toMatchObject({ failed: 0 });
  await page.reload();
  await page.getByTestId('send-1').click();
  await page.getByRole('combobox', { name: 'How it was sent' }).click();
  await page.getByRole('option', { name: 'By hand, with a witness' }).click();
  await page.getByTestId('dispatch-address').fill('4 Invented Street, Pune 411001');
  await page.getByTestId('dispatch-witness').fill('Lata Invented');
  await page.getByTestId('dispatch-save').click();
  await expect(page.getByTestId('notice')).toContainText('Served');
  await expect(page.getByTestId('dispatch')).toContainText('Delivered by hand');

  await page.getByTestId('pay-months').locator('[data-testid^="leave-out-"]').last().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Not heard from yet.');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  // Nothing takes effect until the second administrator agrees, and the asker cannot.
  await expect(page.getByTestId('pay-month').last()).toContainText('Waiting for approval');
  await expect(page.getByTestId('pay-month').last()).toContainText('Not chosen');
  await expect(page.getByTestId('pay-months').locator('[data-testid^="pay-approve-"]')).toHaveCount(
    0,
  );

  const trail = page.getByTestId('trail');
  await expect(trail).toContainText('Case opened');
  await expect(trail).toContainText('Notice 1 sent');
  await expect(trail).toContainText('Lata Invented');
  await page.context().close();
});

test('a second administrator approves how the month is paid', async ({ browser, baseURL }) => {
  const page = await open(browser, baseURL!, ABSENCE_CHECKER_STATE);
  await page.goto(caseUrl);
  await hydrated(page);
  await page.getByTestId('pay-months').locator('[data-testid^="pay-approve-"]').last().click();
  await expect(page.getByTestId('pay-month').last()).toContainText('Left out of the run');
  await expect(page.getByTestId('trail')).toContainText('Pay approved: left out');
  await page.context().close();
});

test('the person reads the notice and replies; HR sees the reply', async ({ browser, baseURL }) => {
  const mine = await open(browser, baseURL!, ABSENCE_PERSON_STATE);
  await mine.goto('/staff/me/exit');
  await hydrated(mine);
  await expect(mine.getByTestId('my-notice')).toContainText('Notice 1');
  // Nothing of HR's side: no witness, no address, no pay choice.
  await expect(mine.getByTestId('my-notices')).not.toContainText('Lata Invented');
  await expect(mine.getByTestId('my-notices')).not.toContainText('Not heard from yet.');
  await mine.getByTestId('my-reply-text').fill('I was looking after a relative and will return.');
  await mine.getByTestId('my-reply-send').click();
  await expect(mine.getByTestId('my-reply')).toContainText('looking after a relative');
  await sound(mine, 'absence-my-notices');
  await mine.context().close();

  const page = await open(browser, baseURL!, ABSENCE_HR_STATE);
  await page.goto(caseUrl);
  await expect(page.getByTestId('replies')).toContainText('looking after a relative');
  await expect(page.getByTestId('trail')).toContainText('Reply received');
  await page.context().close();
});

test('the case screen is sound on a desktop and a phone, light and dark', async ({
  browser,
  baseURL,
}) => {
  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 360, height: 780 },
  ]) {
    const page = await open(browser, baseURL!, ABSENCE_HR_STATE, viewport);
    for (const theme of ['light', 'dark'] as const) {
      await setTheme(page, theme);
      await page.goto(caseUrl);
      await expect(page.getByTestId('trail')).toBeVisible();
      await sound(page, `absence-case-${viewport.width}-${theme}`);
    }
    await page.context().close();
  }
});
