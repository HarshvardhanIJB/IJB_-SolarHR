import type { Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { EMPLOYEE_STATE, HR_STATE, PEOPLE } from './env';
import { closeHomeDb } from './support';

/*
 * The search palette: typing quickly and pressing Enter must open what the person saw selected, never
 * a person who arrived a moment later and took the selection. People, candidates, documents and
 * requests are searched on the server as the person types and arrive below the pages, which are
 * matched in the browser. The palette matches words, never letters scattered over a string (cmdk's
 * own scorer did, over the item's id too): a page typed by name ("payroll") is never outranked by a
 * person whose name merely contains those letters in that order. The home's setup names one person
 * for that, "Payal Rao Lalli" (p-a-y-r-o-l-l in order), who was among the results for "payroll" with
 * the old scorer, whatever else is in the database. These tests hold the search back, type at once,
 * and let it answer between keys and before Enter, then check who is among the results and that
 * Enter opened the page that was selected when it was pressed.
 *
 * Then the search itself: what is found, what is not found by somebody who may not see it, and what
 * a failed search says.
 */

test.afterAll(async () => {
  await closeHomeDb();
});

test.use({ storageState: HR_STATE });

const SEARCH = (url: URL) => url.pathname.includes('search.query');

/** Holds the server search back until `release()`; the rest of the app answers as usual. */
async function holdSearch(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(SEARCH, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

/** The answer to the search for exactly this text. */
const answerFor = (page: Page, q: string) =>
  page.waitForResponse((response) => decodeURIComponent(response.url()).includes(`"q":"${q}"`));

const group = (page: Page, name: string) => page.getByRole('group', { name, exact: true });

/** Two frames, so an answer that has arrived is rendered. */
const painted = (page: Page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );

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
    const release = await holdSearch(page);
    await open(page);
    await page.keyboard.type('Pay groups', { delay: 0 });
    await expect(selected(page)).toContainText('Pay groups');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/payroll\/groups$/);
    release();
  });

  test('results arriving after the last key come below the pages and do not move the selection', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const release = await holdSearch(page);
    await open(page);
    await page.keyboard.type('payroll', { delay: 0 });
    const before = await names(page);
    const visible = (await selected(page).innerText()).split('\n')[0];
    expect(visible).toBe('Payroll');
    const answered = answerFor(page, 'payroll');
    release();
    await answered;
    await painted(page);
    // Whoever works in payroll is found by it now, and comes after every page.
    expect((await names(page)).slice(0, before.length)).toEqual(before);
    expect((await names(page)).join(' ')).not.toContain('Payal');
    expect((await selected(page).innerText()).split('\n')[0]).toBe(visible);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/payroll$/);
  });

  test('results arriving between two keys do not take the selection from the page being typed', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const release = await holdSearch(page);
    await open(page);
    await page.keyboard.type('pay', { delay: 0 });
    const answered = answerFor(page, 'pay');
    release();
    await answered;
    // "Payal" starts with "pay" too: found on the server, so below the page, which keeps the
    // selection.
    await expect(group(page, 'People').getByRole('option', { name: /Payal/ })).toHaveCount(1);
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
    await open(page);
    await page.keyboard.type('payal', { delay: 0 });
    await expect(selected(page)).toContainText(PEOPLE.fuzzy, { timeout: 30_000 });
    for (const [q, selectedPage] of [
      ['payroll', 'Payroll'],
      ['pay groups', 'Pay groups'],
    ] as const) {
      const answered = answerFor(page, q);
      await page.locator('[cmdk-input]').fill(q);
      await answered;
      await painted(page);
      await expect(selected(page)).toContainText(selectedPage);
      expect((await names(page)).join(' ')).not.toContain('Payal');
    }
  });

  test('a person is found by name and opened', async ({ page }) => {
    test.setTimeout(120_000);
    await open(page);
    await page.keyboard.type('Vikram', { delay: 0 });
    await expect(selected(page)).toContainText('Vikram', { timeout: 30_000 });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/people\/[0-9a-f-]{36}$/);
  });
});

test.describe('search', () => {
  /** Moves the selection down until it is inside the group, as a keyboard user does. */
  async function arrowInto(page: Page, name: string) {
    const inGroup = group(page, name).locator('[cmdk-item][aria-selected="true"]');
    for (let i = 0; i < 40 && (await inGroup.count()) === 0; i += 1) {
      await page.keyboard.press('ArrowDown');
    }
    await expect(inGroup).toHaveCount(1);
  }

  test('people and requests are found under their headings and opened with the keyboard', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await open(page);
    await page.keyboard.type(PEOPLE.asha, { delay: 0 });
    await expect(group(page, 'People').getByRole('option').first()).toContainText(PEOPLE.asha, {
      timeout: 30_000,
    });
    await expect(group(page, 'Leave requests').getByRole('option').first()).toContainText(
      PEOPLE.asha,
    );
    await arrowInto(page, 'Leave requests');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/leave\/requests$/);
  });

  test('Escape closes it, and words nothing holds say so', async ({ page }) => {
    test.setTimeout(120_000);
    await open(page);
    await page.keyboard.type('zzqqxx', { delay: 0 });
    await expect(page.getByText('Nothing matches “zzqqxx”')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('[cmdk-input]')).toHaveCount(0);
  });

  test('a failed search says so and can be asked again, never "nothing found"', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.route(SEARCH, (route) => route.abort());
    await open(page);
    await page.keyboard.type(PEOPLE.asha, { delay: 0 });
    const retry = page.getByRole('option', { name: /Search failed/ });
    await expect(retry).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/Nothing matches/)).toHaveCount(0);
    await page.unroute(SEARCH);
    // It is the only choice: the arrow selects it (if it was not already), Enter asks again.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(group(page, 'People').getByRole('option').first()).toContainText(PEOPLE.asha, {
      timeout: 30_000,
    });
  });

  test.describe('as an employee', () => {
    test.use({ storageState: EMPLOYEE_STATE });

    test('finds her own leave and nothing of anybody else’s requests', async ({ page }) => {
      test.setTimeout(120_000);
      await open(page);
      const theirs = answerFor(page, PEOPLE.bala.toLowerCase());
      await page.locator('[cmdk-input]').fill(PEOPLE.bala.toLowerCase());
      await theirs;
      await painted(page);
      // Bala is on approved leave today: that is not a colleague's to see.
      await expect(group(page, 'Leave requests')).toHaveCount(0);
      await expect(group(page, 'Attendance corrections')).toHaveCount(0);
      await expect(group(page, 'Documents')).toHaveCount(0);
      await expect(group(page, 'Candidates')).toHaveCount(0);
      await page.locator('[cmdk-input]').fill(PEOPLE.asha);
      await expect(group(page, 'Leave requests').getByRole('option').first()).toContainText(
        PEOPLE.asha,
        { timeout: 30_000 },
      );
    });
  });
});
