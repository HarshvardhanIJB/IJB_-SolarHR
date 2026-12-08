import { buildFixtureWorkbook } from '@solarhr/module-org/testing';
import { expect, expectNoAxeViolations, setTheme, settle, test, type Page } from '../auth/fixtures';
import { closeOrgDb } from './db';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * The import wizard's screens (upload, map, review, approval) in light and dark at 1440 and 360:
 * axe WCAG 2.2 AA and a baseline for each. They share one import batch, so this is one ordered
 * test; the data is the invented fixture workbook. The approval card names the approvers, which
 * depend on who exists in the e2e database, so it is masked in the baselines.
 */

test.afterAll(async () => {
  await closeOrgDb();
});

const sizes = [
  { width: 1440, height: 900 },
  { width: 360, height: 780 },
] as const;
const themes = ['light', 'dark'] as const;

async function check(
  page: Page,
  name: string,
  mask: ReturnType<Page['locator']>[] = [],
  baseline = true,
) {
  // The pointer rests on the button just clicked; hover colours are not what is being checked.
  await page.mouse.move(0, 0);
  await settle(page);
  const { width } = page.viewportSize()!;
  await expectNoAxeViolations(page, `${name} ${width}`);
  if (baseline)
    await expectScreen(
      page,
      `${name}-${width}-${(await page.evaluate(() => document.documentElement.dataset.theme)) ?? 'light'}.png`,
      { mask },
    );
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test('import wizard screens', async ({ page }) => {
  test.setTimeout(600_000);
  const each = async (work: (theme: (typeof themes)[number]) => Promise<void>) => {
    for (const size of sizes) {
      await page.setViewportSize(size);
      for (const theme of themes) {
        await setTheme(page, theme);
        await work(theme);
      }
    }
  };

  // 1. Upload (no imports exist yet, so the list of earlier imports is empty).
  await each(async () => {
    await page.goto('/staff/organisation/import');
    await expect(
      page.getByRole('heading', { name: 'Upload the hierarchy workbook' }),
    ).toBeVisible();
    await check(page, 'import-upload');
  });

  // Create the batch and map it (once).
  await page.setViewportSize(sizes[0]);
  await setTheme(page, 'light');
  await page.goto('/staff/organisation/import');
  await page.locator('input[type="file"]').setInputFiles({
    name: 'hierarchy-sample.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: await buildFixtureWorkbook(),
  });
  await expect(page).toHaveURL(/\/staff\/organisation\/import\/[0-9a-f-]{36}$/);
  const url = page.url();
  for (const [label, option] of [
    [/Remark .Alpha./, /DHE/],
    [/Remark .Beta./, /DHP/],
  ] as const) {
    await page.getByLabel(label).click();
    await page.getByRole('option', { name: option }).click();
  }
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Review the dry run' })).toBeVisible();

  // 2. Map and review with open items.
  await each(async () => {
    await page.goto(url);
    await expect(page.getByRole('heading', { name: 'Map the file to your masters' })).toBeVisible();
    // The start date defaults to today, so it is masked.
    await expectPickedDate(page);
    await check(page, 'import-map', [page.getByLabel('Positions start on')]);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Review the dry run' })).toBeVisible();
    await check(page, 'import-review-open');
    await page.getByRole('button', { name: /^All/ }).click();
    await check(page, 'import-review-all');
  });

  // 3. Everything decided: review (ready) and the approval step before submitting.
  await page.setViewportSize(sizes[0]);
  await page.goto(url);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: /^Needs a decision/ }).click();
  await page.getByRole('button', { name: /^Accept \d+ items? shown/ }).click();
  await expect(page.getByText('Every item has a decision. You can continue.')).toBeVisible();
  await each(async () => {
    await page.goto(url);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByText('Every item has a decision. You can continue.')).toBeVisible();
    await check(page, 'import-review-ready');
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Send for approval' })).toBeVisible();
    await check(page, 'import-approval-draft');
  });

  // 4. Submitted: waiting for a second person.
  await page.setViewportSize(sizes[0]);
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(
    page.getByText('You made this change. A second person has to approve it.'),
  ).toBeVisible();
  await each(async () => {
    await page.goto(url);
    await expect(
      page.getByText('You made this change. A second person has to approve it.'),
    ).toBeVisible();
    await // The approvers' names (and so the card's height) depend on who exists in the database: no baseline.
    await check(page, 'import-approval-waiting', [], false);
  });
});
