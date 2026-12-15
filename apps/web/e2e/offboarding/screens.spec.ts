import { expect, setTheme, test } from '../auth/fixtures';
import { pickDate } from '../rules/helpers';
import { OFF_KEYBOARD_STATE, OFF_PEOPLE, OFF_SCREENS_STATE, addDays, dayFirst } from './env';
import { readEnv, today } from './support';
import { check, sessionOf, THEMES } from './screens.shared';

/*
 * Every offboarding screen at 1440 px (project `off`) and 360 px (`off-phone`), light and dark, as HR
 * unless said otherwise. Nothing here changes data. The lists hold only this package's own people
 * (no other package makes exits). Each screen first says in words what has to be on it, so that a
 * picture that is steady but wrong still fails. One screen per test.
 */

for (const theme of THEMES) {
  test.describe(`offboarding screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('exits', async ({ page }) => {
      const env = readEnv();
      await page.goto('/staff/people/exits');
      const row = page.getByTestId('exit-row').filter({ hasText: OFF_PEOPLE.screens });
      await expect(row).toHaveCount(1);
      for (const fact of [
        'Resignation',
        'Serving notice',
        `Last working day ${dayFirst(addDays(env.today, 20))}`,
        'Quality Engineer',
      ])
        await expect(row).toContainText(fact);
      await check(page, 'exits', theme);
    });

    test('one exit', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/people/exits/${env.screensCase}`);
      await page.getByTestId('clearance').waitFor();
      const main = page.getByRole('main');
      for (const fact of [
        OFF_PEOPLE.screens,
        'Resignation',
        'Serving notice',
        dayFirst(addDays(env.today, 20)),
        'Moving to Bengaluru with my family.',
        'Company property',
        'IT: Email, systems and access closed',
        'Finance: Advances, loans and claims settled',
      ])
        await expect(main).toContainText(fact);
      await expect(page.getByTestId('clearance-item').filter({ hasText: 'IT:' })).toContainText(
        'Cleared',
      );
      await expect(page.getByTestId('settlement')).toContainText('Full and final settlement');
      await check(page, 'exit', theme);
    });

    test('record an exit', async ({ page }) => {
      await page.goto('/staff/people/exits/new');
      await page.getByRole('searchbox', { name: 'Find a person by name' }).fill('Tarun Demo-Ex');
      await page.getByTestId('person-option').filter({ hasText: OFF_PEOPLE.target }).click();
      await expect(page.getByTestId('exit-person')).toContainText(OFF_PEOPLE.target);
      await expect(page.getByRole('main')).toContainText('Kind of exit');
      await check(page, 'new-exit', theme);
    });

    test('clearance queue', async ({ page }) => {
      await page.goto('/staff/people/exits/clearance');
      const items = page.getByTestId('queue-item').filter({ hasText: OFF_PEOPLE.screens });
      await expect(items).toHaveCount(4);
      await expect(items.filter({ hasText: 'IT:' })).toContainText('Cleared');
      await expect(items.filter({ hasText: 'HR:' })).toContainText('To clear');
      await check(page, 'clearance-queue', theme);
    });

    test('my exit', async ({ browser, baseURL }) => {
      const env = readEnv();
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        test.info().project.use.viewport!,
        theme,
        OFF_SCREENS_STATE,
      );
      try {
        await page.goto('/staff/me/exit');
        await page.getByTestId('my-exit').waitFor();
        const main = page.getByRole('main');
        for (const fact of ['Resignation', 'Serving notice', dayFirst(addDays(env.today, 20))])
          await expect(main).toContainText(fact);
        // The employee sees their checklist, never the rehire decision or anyone's notes.
        await expect(main).toContainText('Clearance');
        await check(page, 'my-exit', theme);
      } finally {
        await context.close();
      }
    });

    test('resign', async ({ browser, baseURL }) => {
      const { context, page } = await sessionOf(
        browser,
        baseURL!,
        test.info().project.use.viewport!,
        theme,
        OFF_KEYBOARD_STATE,
      );
      try {
        await page.goto('/staff/me/exit');
        await page.getByTestId('resign').waitFor();
        await expect(page.getByRole('main')).toContainText('Your notice is');
        await check(page, 'resign', theme);
      } finally {
        await context.close();
      }
    });
  });
}

test('a release the kind no longer offers is cleared and said, until one is chosen', async ({
  page,
}) => {
  const choose = async (label: string, option: string) => {
    await page.getByRole('combobox', { name: label }).first().click();
    await page.getByRole('option', { name: option }).click();
  };
  await page.goto('/staff/people/exits/new');
  await page.getByRole('searchbox', { name: 'Find a person by name' }).fill('Tarun Demo-Ex');
  await page.getByTestId('person-option').filter({ hasText: OFF_PEOPLE.target }).click();
  await choose('Kind of exit', 'Termination');
  await pickDate(
    page,
    page.getByTestId('last-day').getByRole('button').first(),
    addDays(today(), 1),
  );
  await choose('Why the notice is shorter', 'Company pays in lieu of the rest');
  await expect(page.getByTestId('release-cleared')).toHaveCount(0);
  // A contract end is never paid in lieu.
  await choose('Kind of exit', 'End of contract');
  await expect(page.getByTestId('release-cleared')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Why the notice is shorter' })).toContainText(
    'No release',
  );
  await choose('Why the notice is shorter', 'Notice waived by the company');
  await expect(page.getByTestId('release-cleared')).toHaveCount(0);
});
