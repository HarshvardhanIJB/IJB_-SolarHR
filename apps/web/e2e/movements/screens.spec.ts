import { setTheme, test } from '../auth/fixtures';
import { AST_APPROVER_STATE, AST_PEOPLE } from '../assets/env';
import { readEnv } from '../assets/support';
import { check, sessionOf, THEMES } from '../assets/screens.shared';

/*
 * Move screens and celebrations at 1440 px and 360 px, light and dark. Lists that other packages'
 * people appear in are masked: their content depends on what ran before and on the day.
 */

for (const theme of THEMES) {
  test.describe(`movement screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('propose a move', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/people/moves/new?person=${env.persons.keyboard}`);
      await page.getByTestId('move-person').getByText(AST_PEOPLE.keyboard).waitFor();
      await check(page, 'new-move', theme);
    });

    test('a move waiting for its approver', async ({ browser, baseURL, viewport }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        viewport!,
        theme,
        AST_APPROVER_STATE,
      );
      await page.goto(`/staff/people/moves/${env.screens.moveId}`);
      await page.getByTestId('approve').waitFor();
      await check(page, 'move', theme);
      await context.close();
    });

    test('celebrations', async ({ page }) => {
      await page.goto('/staff/company/celebrations');
      await page.getByRole('heading', { name: 'Work anniversaries' }).waitFor();
      await check(page, 'celebrations', theme, [page.getByRole('main').locator('ul, p')]);
    });
  });
}
