import type { Page } from '@playwright/test';
import { expect, setTheme, test } from '../auth/fixtures';
import {
  AST_APPROVER_STATE,
  AST_HOLDER_STATE,
  AST_KIT,
  AST_PEOPLE,
  AST_SCREENS_STATE,
  AST_TAG,
  boughtOn,
  dayFirst,
} from './env';
import { refreshInBackground } from '../shared/refresh';
import { readEnv } from './support';
import { check, sessionOf, THEMES } from './screens.shared';

/*
 * Every asset screen at 1440 px (project `ast`) and 360 px (`ast-phone`), light and dark. Nothing
 * here changes data. The register is filtered to this package's own equipment, so other rows do
 * not move the pictures. Each screen first says in words what has to be on it, so that a picture
 * that is steady but wrong still fails.
 */

const phone = (page: Page) => page.viewportSize()!.width < 500;

/** A row of the register: a table row on a desktop, a card on a phone. */
const registerRows = (page: Page) =>
  phone(page)
    ? page.getByRole('list', { name: 'Asset register' }).getByRole('listitem')
    : page.getByRole('table', { name: 'Asset register' }).locator('tbody tr');

const item = (page: Page, text: string) =>
  page.getByRole('main').getByRole('listitem').filter({ hasText: text });

for (const theme of THEMES) {
  test.describe(`asset screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    // One test per screen: a test that takes several screens in turn used half of its minute on an
    // idle machine and went over it under the load of the whole chain.
    test('register', async ({ page }) => {
      await page.goto('/staff/assets');
      await page
        .getByRole('searchbox', { name: 'Search tag, serial, name or holder' })
        .fill(AST_TAG);
      // Three laptops and three phones of this package; the demo stock is filtered out.
      await expect(registerRows(page)).toHaveCount(6);
      await expect(page.getByText('DHE-LT-001', { exact: true })).toHaveCount(0);
      const issued = registerRows(page).filter({ hasText: `${AST_TAG}-LT-3` });
      for (const fact of ['Laptop', 'Demo Notebook 14', 'Issued', AST_PEOPLE.screens])
        await expect(issued).toContainText(fact);
      const free = registerRows(page).filter({ hasText: `${AST_TAG}-PH-1` });
      for (const fact of ['Mobile phone', 'Demo Phone A5', 'In stock', 'Company stock'])
        await expect(free).toContainText(fact);
      await check(page, 'register', theme);
    });

    test('one asset', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/assets/${env.screens.assetId}`);
      await page.getByRole('heading', { name: 'History' }).waitFor();
      const main = page.getByRole('main');
      for (const fact of [
        `${AST_TAG}-LT-3`,
        `${AST_TAG}-LT-3-SN`,
        'Demo Notebook 14',
        AST_PEOPLE.screens,
        '₹60,000',
        dayFirst(boughtOn(env.today)),
        'Added to the register',
        'Issued',
      ])
        await expect(main).toContainText(fact);
      await check(page, 'asset', theme);
    });

    test('kits', async ({ page }) => {
      await page.goto('/staff/assets/kits');
      await page.getByText(AST_KIT).waitFor();
      for (const fact of ['L6', 'Laptop', 'Mobile phone', 'Safety helmet'])
        await expect(item(page, AST_KIT)).toContainText(fact);
      await check(page, 'kits', theme);
    });

    test('reports', async ({ page }) => {
      const env = readEnv();
      await page.goto('/staff/assets/reports');
      await page.getByText(AST_PEOPLE.screens).waitFor();
      for (const fact of [
        'Damaged',
        'The screen has a crack along one corner',
        `Happened on ${dayFirst(env.today)}`,
        `${AST_TAG}-LT-3`,
      ])
        await expect(item(page, AST_PEOPLE.screens)).toContainText(fact);
      await check(page, 'reports', theme);
    });

    test('handovers', async ({ page }) => {
      const env = readEnv();
      await page.goto('/staff/assets/handovers');
      const handover = page.getByTestId('handover').filter({ hasText: AST_PEOPLE.screens });
      for (const fact of [`Issued ${dayFirst(env.today)}`, 'Signed', 'Safety helmet'])
        await expect(handover).toContainText(fact);
      await check(page, 'handovers', theme);
    });

    test('new handover', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/assets/handovers/new?person=${env.persons.keyboard}`);
      await expect(page.getByTestId('handover-line')).toHaveCount(3);
      // The kit takes the first free equipment by tag: LT-3 is already out.
      const lines = page.getByTestId('handover-line');
      await expect(lines.nth(0)).toContainText(`${AST_TAG}-LT-1`);
      await expect(lines.nth(1)).toContainText(`${AST_TAG}-PH-1`);
      await expect(lines.nth(2)).toContainText('Safety helmet');
      await expect(page.getByRole('main')).toContainText(AST_PEOPLE.keyboard);
      await check(page, 'new-handover', theme);
    });

    test('exit clearance, not started', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/assets/clearance/${env.persons.screens}`);
      await page.getByRole('heading', { name: 'Still held' }).waitFor();
      const main = page.getByRole('main');
      for (const fact of [
        `Assets of ${AST_PEOPLE.screens}`,
        'AST-ENG1 · Quality Engineer · Quality',
        `${AST_TAG}-LT-3`,
        'Safety helmet',
        `Issued ${dayFirst(env.today)}`,
      ])
        await expect(main).toContainText(fact);
      // Nothing is worked out until the clearance is started.
      await expect(page.getByTestId('clearance-total')).toHaveCount(0);
      await check(page, 'clearance-start', theme);
    });

    test('record changes: the queue', async ({ browser, baseURL, viewport }) => {
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_APPROVER_STATE,
      );
      await page.goto('/staff/people/changes');
      const asked = page.getByTestId('change-request').filter({ hasText: AST_PEOPLE.screens });
      for (const fact of ['Address', 'Waiting for HR']) await expect(asked).toContainText(fact);
      await check(page, 'change-queue', theme);
      await context.close();
    });

    test('record changes: one review', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_APPROVER_STATE,
      );
      await page.goto(`/staff/people/changes/${env.screens.changeId}`);
      await page.getByTestId('approve').waitFor();
      const table = page.getByTestId('before-after');
      for (const fact of ['7 Old Demo Lane', '411001', '18 New Demo Street', '411045'])
        await expect(table).toContainText(fact);
      for (const fact of [AST_PEOPLE.screens, 'Waiting for HR', 'Moved last week'])
        await expect(page.getByRole('main')).toContainText(fact);
      await check(page, 'change-review', theme);
      await context.close();
    });

    test('an employee: their assets', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_SCREENS_STATE,
      );
      await page.goto('/staff/me/assets');
      await expect(page.getByTestId('held-item')).toHaveCount(2);
      const laptop = page.getByTestId('held-item').filter({ hasText: `${AST_TAG}-LT-3` });
      await expect(laptop).toContainText(`Received ${dayFirst(env.today)}`);
      await expect(laptop).toContainText('Reported');
      await expect(page.getByTestId('to-sign')).toHaveCount(0);
      await check(page, 'my-assets', theme);
      await context.close();
    });

    test('an employee: their change requests', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_SCREENS_STATE,
      );
      await page.goto('/staff/me/changes');
      const mine = page.getByTestId('my-change');
      for (const fact of [
        'Address',
        'Waiting for HR',
        `Asked on ${dayFirst(env.screens.changeAskedOn)}`,
      ])
        await expect(mine).toContainText(fact);
      await check(page, 'my-changes', theme);
      await context.close();
    });

    test('an employee with nothing: empty pages', async ({ browser, baseURL, viewport }) => {
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_HOLDER_STATE,
      );
      await page.goto('/staff/me/assets');
      await expect(page.getByText('Nothing is recorded with you.')).toBeVisible();
      // The menu offers an employee their own things and the celebrations, none of the HR pages.
      if (!phone(page)) {
        const menu = page.getByRole('navigation').first();
        // Only the section of the current page starts open; the celebrations are in another one.
        const organisation = menu.getByRole('button', { name: 'Organisation' });
        if ((await organisation.getAttribute('aria-expanded')) === 'false')
          await organisation.click();
        await expect(organisation).toHaveAttribute('aria-expanded', 'true');
        for (const entry of ['My assets', 'Celebrations'])
          await expect(menu.getByRole('link', { name: entry, exact: true })).toBeVisible();
        for (const entry of ['Assets', 'Moves', 'Record changes'])
          // Hidden ones too: a link in a closed section would still be offered.
          await expect(
            menu.getByRole('link', { name: entry, exact: true, includeHidden: true }),
          ).toHaveCount(0);
      }
      await check(page, 'my-assets-empty', theme);
      await page.goto('/staff/me/changes');
      await expect(page.getByText('No requests yet')).toBeVisible();
      await page.goto('/staff/me/moves');
      await expect(page.getByText('No moves yet')).toBeVisible();
      await context.close();
    });

    test('an employee with nothing: refused pages', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_HOLDER_STATE,
      );
      // An employee has no business in the register, a colleague's clearance or the HR queue.
      for (const path of [
        '/staff/assets',
        `/staff/assets/clearance/${env.persons.screens}`,
        '/staff/people/changes',
        `/staff/people/changes/${env.screens.changeId}`,
      ]) {
        await page.goto(path);
        // "You do not have access to this", or for a single record "not here, or you do not …".
        await expect(page.getByRole('main').getByText(/do not have access to/), path).toBeVisible();
        await expect(page.getByRole('main')).not.toContainText(AST_PEOPLE.screens);
      }
      await page.goto('/staff/assets');
      await page.getByText('You do not have access to this.').waitFor();
      await expect(page.getByTestId('asset-export')).toHaveCount(0);
      await check(page, 'register-refused', theme);
      await context.close();
    });
  });
}

test('a refresh that fails keeps the register on screen, with the error and a retry above it', async ({
  page,
}) => {
  await page.goto('/staff/assets');
  await page.getByRole('searchbox', { name: 'Search tag, serial, name or holder' }).fill(AST_TAG);
  await expect(registerRows(page)).toHaveCount(6);
  const request = '**/api/trpc/*assets.register.list*';
  await page.route(request, (route) => route.abort());
  await refreshInBackground(page);
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  await expect(registerRows(page)).toHaveCount(6);
  await expect(page.getByText('No equipment matches')).toHaveCount(0);
  await page.unroute(request);
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(registerRows(page)).toHaveCount(6);
});
