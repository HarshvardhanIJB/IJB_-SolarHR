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

    test('a move: the list, its proposer and its approver', async ({
      page,
      browser,
      baseURL,
      viewport,
    }) => {
      const env = readEnv();
      await page.goto('/staff/people/moves');
      const row = page
        .getByRole('main')
        .getByRole('listitem')
        .filter({ hasText: AST_PEOPLE.screens });
      for (const fact of ['Redesignation', 'Waiting for approval', `From ${dayFirst(env.today)}`])
        await expect(row).toContainText(fact);
      await check(page, 'moves', theme);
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
      await check(page, 'celebrations', theme, [page.getByRole('main').locator('ul, p')]);
    });
  });
}
