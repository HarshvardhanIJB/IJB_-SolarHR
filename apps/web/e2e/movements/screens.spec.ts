import { expect, setTheme, test } from '../auth/fixtures';
import { AST_APPROVER_STATE, AST_PEOPLE, celebrationDates, dayFirst } from '../assets/env';
import { readEnv } from '../assets/support';
import { check, sessionOf, THEMES } from '../assets/screens.shared';

/*
 * Move screens and celebrations at 1440 px and 360 px, light and dark. Lists that other packages'
 * people appear in are masked: their content depends on what ran before and on the day. What has
 * to be there is said in words first.
 */

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

for (const theme of THEMES) {
  test.describe(`movement screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('propose a move', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/people/moves/new?person=${env.persons.keyboard}`);
      await page.getByTestId('move-person').getByText(AST_PEOPLE.keyboard).waitFor();
      const main = page.getByRole('main');
      for (const fact of ['Quality Engineer', 'Takes effect on', 'A pay revision is needed'])
        await expect(main).toContainText(fact);
      await check(page, 'new-move', theme);
    });

    test('a move: the list', async ({ page }) => {
      const env = readEnv();
      await page.goto('/staff/people/moves');
      const row = page
        .getByRole('main')
        .getByRole('listitem')
        .filter({ hasText: AST_PEOPLE.screens });
      for (const fact of ['Redesignation', 'Waiting for approval', `From ${dayFirst(env.today)}`])
        await expect(row).toContainText(fact);
      await check(page, 'moves', theme);
    });

    test('a move: its proposer and its approver', async ({ page, browser, baseURL, viewport }) => {
      const env = readEnv();
      // Whoever proposed a move is offered no decision on it.
      await page.goto(`/staff/people/moves/${env.screens.moveId}`);
      await expect(page.getByTestId('before-after')).toContainText('Quality Lead');
      await expect(page.getByTestId('approve')).toHaveCount(0);

      const approver = await sessionOf(browser, baseURL!, viewport!, theme, AST_APPROVER_STATE);
      await approver.page.goto(`/staff/people/moves/${env.screens.moveId}`);
      await approver.page.getByTestId('approve').waitFor();
      const table = approver.page.getByTestId('before-after');
      for (const fact of ['Quality Engineer', 'Quality Lead', 'AST-ENG1', 'L6'])
        await expect(table).toContainText(fact);
      for (const fact of [
        AST_PEOPLE.screens,
        'Redesignation',
        'Waiting for approval',
        `Takes effect on ${dayFirst(env.today)}`,
        'Leads the site checks now',
        `Proposed by ${AST_PEOPLE.hr}`,
      ])
        await expect(approver.page.getByRole('main')).toContainText(fact);
      await check(approver.page, 'move', theme);
      await approver.context.close();
    });

    test('celebrations', async ({ page }) => {
      const env = readEnv();
      const dates = celebrationDates(env.today);
      await page.goto('/staff/company/celebrations');
      await page.getByRole('heading', { name: 'Work anniversaries' }).waitFor();
      const who = (name: string) => page.getByTestId('celebration').filter({ hasText: name });

      // A birthday is a day and a month: "11 December · In 3 days", never a year or an age.
      const [, month, date] = dates.siaBirthday.split('-').map(Number) as [number, number, number];
      await expect(who(AST_PEOPLE.screens).filter({ hasText: 'In 3 days' })).toContainText(
        `Quality · ${date} ${MONTH_NAMES[month - 1]} · In 3 days`,
      );
      await expect(page.getByRole('main')).not.toContainText('1992');
      // Aarav's birthday is today and kept private.
      await expect(who(AST_PEOPLE.story).filter({ hasText: 'Today' })).toHaveCount(0);
      // Four whole years in five days.
      await expect(who(AST_PEOPLE.keyboard)).toContainText('4 years · In 5 days');
      await expect(who(AST_PEOPLE.approver)).toContainText(`Joined ${dayFirst(dates.arunJoined)}`);
      await expect(
        page.getByRole('switch', { name: 'Keep my birthday private' }),
      ).not.toBeChecked();
      // The lists also hold everyone else in the organisation with a birthday, an anniversary or a
      // join date near today, which depends on the day and on what ran before. For the picture only
      // this package's one person of each list stays (hidden, not removed), so it always has one row
      // per list and the same height. The rows are in the picture; only the day and month of a
      // birthday (a different length every day) are printed as one fixed date.
      const kept: Record<string, string> = {
        Birthdays: AST_PEOPLE.screens,
        'Work anniversaries': AST_PEOPLE.keyboard,
        'New joiners': AST_PEOPLE.approver,
      };
      await page.getByTestId('celebration').first().waitFor();
      await page.evaluate((keep) => {
        for (const row of document.querySelectorAll<HTMLElement>('[data-testid="celebration"]')) {
          const card = row.closest('ul')!.parentElement!;
          const title = card.innerText.split('\n')[0]!.trim();
          const name = row.querySelector('p')!.textContent!.trim();
          if (keep[title] !== name) row.style.display = 'none';
        }
      }, kept);
      await expect(page.locator('[data-testid="celebration"]:visible')).toHaveCount(3);
      const dayAndMonth = MONTH_NAMES.join('|');
      await check(
        page,
        'celebrations',
        theme,
        [],
        [{ pattern: new RegExp(`\\b\\d{1,2} (?:${dayAndMonth})\\b`), to: '28 September' }],
      );
    });
  });
}

test('my moves says so when the list cannot be loaded, with a retry, instead of loading for ever', async ({
  page,
}) => {
  const request = '**/api/trpc/*movements.mine*';
  await page.route(request, (route) => route.abort());
  await page.goto('/staff/me/moves');
  const retry = page.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  await expect(page.getByText('This could not be loaded')).toBeVisible();
  await page.unroute(request);
  await retry.click();
  await expect(retry).toHaveCount(0);
});
