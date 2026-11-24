import type { Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { HR_STATE, PEOPLE } from './env';
import { closeHomeDb } from './support';

/*
 * The search palette: typing quickly and pressing Enter must open what the person saw selected, never
 * a person who arrived a moment later and took the selection. The people names load in the
 * background and join the list when they arrive. The palette matches words, never letters scattered
 * over a string (cmdk's own scorer did, over the item's id too): a page typed by name ("payroll") is
 * never outranked by a person whose name merely contains those letters in that order. The home's
 * setup names one person for that, "Payal Rao Lalli" (p-a-y-r-o-l-l in order), who is in the list for
 * every test here and was among the results for "payroll" with the old scorer, whatever else is in
 * the database. These tests hold the names back, type at once, and let them arrive between keys and
 * before Enter, then check who is among the results and that Enter opened the page that was selected
 * when it was pressed.
 */

test.afterAll(async () => {
  await closeHomeDb();
});

test.use({ storageState: HR_STATE });

const NAMES = '**/api/trpc/people.directory.names*';

/** Holds the people names back until `release()`; the rest of the app answers as usual. */
async function holdNames(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(NAMES, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

const selected = (page: Page) => page.locator('[cmdk-item][aria-selected="true"]');
const names = (page: Page) => page.locator('[cmdk-item]').allInnerTexts();

async function open(page: Page) {
  await page.goto('/staff/approvals');
  await page.keyboard.press('ControlOrMeta+k');
  await page.locator('[cmdk-input]').waitFor();
}

test.describe('Enter acts on the selected result', () => {
  test('typing at once and pressing Enter before the people arrive opens the page that was typed', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const release = await holdNames(page);
    await open(page);
    await page.keyboard.type('Pay groups', { delay: 0 });
    await expect(selected(page)).toContainText('Pay groups');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/payroll\/groups$/);
    release();
  });

  test('people arriving after the last key add nobody to the results and do not move the selection', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const release = await holdNames(page);
    await open(page);
    await page.keyboard.type('payroll', { delay: 0 });
    const before = await names(page);
    const visible = (await selected(page).innerText()).split('\n')[0];
    expect(visible).toBe('Payroll');
    release();
    await page.waitForResponse((response) => response.url().includes('people.directory.names'));
    // Another frame so the late answer has been rendered if it ever is.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    expect(await names(page)).toEqual(before);
    expect((await names(page)).join(' ')).not.toContain('Payal');
    expect((await selected(page).innerText()).split('\n')[0]).toBe(visible);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/payroll$/);
  });

  test('people arriving between two keys do not take the selection from the page being typed', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const release = await holdNames(page);
    await open(page);
    await page.keyboard.type('pay', { delay: 0 });
    release();
    await page.waitForResponse((response) => response.url().includes('people.directory.names'));
    // "Payal" starts with "pay" too: equal to the page, so the page given first keeps the selection.
    await expect(page.locator('[cmdk-item]', { hasText: 'Payal' })).toHaveCount(1);
    expect((await selected(page).innerText()).split('\n')[0]).toBe('Payroll');
    await page.keyboard.type('roll', { delay: 0 });
    // With the whole word typed, the person whose name only holds its letters is gone.
    await expect(page.locator('[cmdk-item]', { hasText: 'Payal' })).toHaveCount(0);
    const visible = (await selected(page).innerText()).split('\n')[0];
    expect(visible).toBe('Payroll');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/payroll$/);
  });

  test('a person whose name holds the letters of a page in order is not a result for it', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/staff/approvals');
    // The names are in the list once they have loaded and rendered: "Payal" is found by "payal".
    await expect(async () => {
      await page.keyboard.press('ControlOrMeta+k');
      await page.locator('[cmdk-input]').waitFor();
      await page.keyboard.type('payal', { delay: 0 });
      await expect(selected(page)).toContainText(PEOPLE.fuzzy, { timeout: 1500 });
    }).toPass({ timeout: 30_000 });
    await page.locator('[cmdk-input]').fill('payroll');
    await expect(selected(page)).toContainText('Payroll');
    expect((await names(page)).join(' ')).not.toContain('Payal');
    await page.locator('[cmdk-input]').fill('pay groups');
    await expect(selected(page)).toContainText('Pay groups');
    expect((await names(page)).join(' ')).not.toContain('Payal');
  });

  test('a person loaded before the palette opens is found by name and opened', async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/staff/approvals');
    // The names are in the list the next time the palette opens, once they have loaded and rendered.
    await expect(async () => {
      await page.keyboard.press('ControlOrMeta+k');
      await page.locator('[cmdk-input]').waitFor();
      await page.keyboard.type('Vikram', { delay: 0 });
      await expect(selected(page)).toContainText('Vikram', { timeout: 1500 });
    }).toPass({ timeout: 30_000 });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/people\/[0-9a-f-]{36}$/);
  });
});
