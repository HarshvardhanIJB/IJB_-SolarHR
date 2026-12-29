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

/** The answer to the search for exactly this text (it goes by POST, so the text is in the body). */
const answerFor = (page: Page, q: string) =>
  page.waitForResponse(
    (response) =>
      SEARCH(new URL(response.url())) &&
      (response.request().postData() ?? '').includes(`"q":"${q}"`),
  );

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

  /** The row under the results: searching, or the failure with its button. */
  const statusRow = (page: Page) => page.locator('[data-search-status]');
  /** Whether that row is after the list, where the list's re-ordering cannot move it. */
  const afterTheList = (page: Page) =>
    page.evaluate(() => {
      const list = document.querySelector('[cmdk-list]')!;
      const row = document.querySelector('[data-search-status]')!;
      return (
        !list.contains(row) &&
        !!(list.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)
      );
    });

  /** Tab from the box to "Try again" and press it, as a keyboard user does. */
  async function tryAgain(page: Page) {
    const retry = page.getByRole('button', { name: 'Try again' });
    for (let i = 0; i < 4 && !(await retry.evaluate((el) => el === document.activeElement)); i++) {
      await page.keyboard.press('Tab');
    }
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    // The button is gone; the keyboard is back in the box.
    await expect(page.locator('[cmdk-input]')).toBeFocused();
  }

  test('a failed search says so and can be asked again, never "nothing found"', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.route(SEARCH, (route) => route.abort());
    await open(page);
    await page.keyboard.type(PEOPLE.asha, { delay: 0 });
    await expect(statusRow(page)).toContainText('Search failed', { timeout: 30_000 });
    await expect(page.getByText(/Nothing matches/)).toHaveCount(0);
    await page.unroute(SEARCH);
    await tryAgain(page);
    await expect(group(page, 'People').getByRole('option').first()).toContainText(PEOPLE.asha, {
      timeout: 30_000,
    });
    // Arrows and typing still reach the palette.
    const before = await selected(page).innerText();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => selected(page).innerText()).not.toBe(before);
    await page.keyboard.type('x');
    await expect(page.locator('[cmdk-input]')).toHaveValue(`${PEOPLE.asha}x`);
  });

  test('a failure and the wait stay under the pages that match, and Enter still opens one', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.route(SEARCH, (route) => route.abort());
    await open(page);
    for (const q of ['pay', 'payr', 'payroll']) {
      await page.locator('[cmdk-input]').fill(q);
      await expect(statusRow(page)).toContainText('Search failed', { timeout: 30_000 });
      expect(await afterTheList(page), q).toBe(true);
      await expect(selected(page)).toContainText('Pay');
    }
    await page.unroute(SEARCH);
    const release = await holdSearch(page);
    await page.locator('[cmdk-input]').fill('pay groups');
    await expect(page.locator('[data-search-status="loading"]')).toHaveCount(1);
    expect(await afterTheList(page)).toBe(true);
    release();
    await expect(statusRow(page)).toHaveCount(0, { timeout: 30_000 });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/payroll\/groups$/);
  });

  test('with no connection the search says it failed, not that nothing matches', async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    await open(page);
    await context.setOffline(true);
    try {
      await page.keyboard.type('zzqqxx', { delay: 0 });
      await expect(statusRow(page)).toContainText('Search failed', { timeout: 30_000 });
      await expect(page.getByText(/Nothing matches/)).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
    await tryAgain(page);
    await expect(page.getByText('Nothing matches “zzqqxx”')).toBeVisible({ timeout: 30_000 });
  });

  /**
   * Makes the inbox the palette reads hold one approval with this title: the story has none whose
   * title carries a name, or a word nothing else holds.
   */
  async function putInInbox(page: Page, title: string) {
    await page.route(
      (url) => url.pathname.includes('approvals.inbox.list'),
      async (route) => {
        const response = await route.fetch();
        const answers = (await response.json()) as { result: { data: unknown[] } }[];
        const asked = new URL(route.request().url()).pathname.split('/').pop()!.split(',');
        answers[asked.indexOf('approvals.inbox.list')]!.result.data = [
          { requestId: '00000000-0000-4000-8000-000000000009', title, stepName: 'HR review' },
        ];
        await route.fulfill({ response, json: answers });
      },
    );
  }

  test('an approval that is the only match is selected by itself once the search answers', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // Words no person, page or record holds.
    await putInInbox(page, 'Probation of Zzyzx Quillon');
    const approval = group(page, 'Waiting for you').getByRole('option');
    let release = await holdSearch(page);
    await open(page);
    await page.keyboard.type('zzyzx', { delay: 0 });
    release();
    await expect(approval).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });

    // Listed but held while the next answer is on its way, then selected again with no arrow.
    release = await holdSearch(page);
    await page.keyboard.press('Backspace');
    await painted(page);
    await expect(approval).toHaveAttribute('aria-disabled', 'true');
    await expect(selected(page)).toHaveCount(0);
    release();
    await expect(approval).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/request=00000000-0000-4000-8000-000000000009$/);
  });

  test('an approval that is ready first does not take Enter from the person typed', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    // An approval naming the same person as the search.
    await putInInbox(page, `Probation of ${PEOPLE.asha}`);
    const release = await holdSearch(page);
    await open(page);
    const inbox = page.waitForResponse((r) => r.url().includes('approvals.inbox.list'));
    await page.keyboard.type(PEOPLE.asha, { delay: 0 });
    await inbox;
    await painted(page);
    // The inbox has answered and the search has not: the approval is not offered yet.
    await expect(group(page, 'Waiting for you')).toHaveCount(0);
    release();
    await expect(group(page, 'Waiting for you').getByRole('option')).toHaveCount(1, {
      timeout: 30_000,
    });
    await expect(selected(page)).toContainText(PEOPLE.asha);
    await expect(selected(page)).not.toContainText('Probation');

    // While the next answer is on its way the approval stays listed, and cannot be selected.
    const approval = group(page, 'Waiting for you').getByRole('option');
    const answer = await holdSearch(page);
    await page.keyboard.press('Backspace');
    await painted(page);
    await expect(approval).toHaveCount(1);
    await expect(approval).toHaveAttribute('aria-disabled', 'true');
    answer();
    await expect(approval).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
    await expect(selected(page)).not.toContainText('Probation');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/staff\/people\/[0-9a-f-]{36}$/);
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
