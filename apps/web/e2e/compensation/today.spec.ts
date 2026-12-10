import { collectErrors, expect, test } from '../auth/fixtures';
import { MAKER_STATE } from './env';
import { closeCompDb, orgTodayFromDb, personIdBySeat, structureIdByCode } from './db';
import { sessionFrom } from './support';

/*
 * Regression: the screens take "today" from the server (the organisation's date), never from the
 * browser's clock. The browser clock is set to an instant whose date in the browser's own time
 * zone is the day BEFORE the organisation's date (as it is for five and a half hours every night
 * between UTC and India), in two zones. A screen that derived its default date from the browser
 * would show the wrong day and fail to hydrate (a console error).
 */

test.afterAll(async () => {
  await closeCompDb();
});

const day = (iso: string, shift: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + shift);
  return d.toISOString().slice(0, 10);
};
const shown = (iso: string) =>
  new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${iso}T00:00:00Z`));

// Each instant falls on the day BEFORE the organisation's date in that zone. (Zones west of UTC are
// left out: the design system's date display shifts a plain date back a day there; see the report.)
for (const [timezoneId, utcTime] of [
  ['UTC', '20:00:00'],
  ['Asia/Kolkata', '10:00:00'],
] as const) {
  test(`dates default to the organisation's date, not the browser's (${timezoneId})`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(120_000);
    const { page, context } = await sessionFrom(browser, baseURL!, MAKER_STATE, { timezoneId });
    const orgToday = await orgTodayFromDb();
    expect(orgToday).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // An instant that is the day before the organisation's date in this browser's own zone.
    const browserDay = day(orgToday, -1);
    await page.clock.setFixedTime(new Date(`${browserDay}T${utcTime}Z`));
    const errors = collectErrors(page);
    const localDate = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    expect(localDate, 'the browser really is on another day').not.toBe(orgToday);

    // Policy matrix: "As of" starts on the organisation's date.
    await page.goto('/staff/compensation/policy');
    await expect(page.locator('button', { hasText: shown(orgToday) }).first()).toBeVisible();
    await expect(page.getByText(shown(localDate))).toHaveCount(0);

    // Designer breakdown: "Month of" starts on the organisation's date.
    const std = await structureIdByCode('STD');
    await page.goto(`/staff/compensation/structures/${std}`);
    await expect(page.getByTestId('versions')).toBeVisible();
    // Inside the versions list: the navigation now has links of its own that start with "Open".
    const version = await page
      .getByTestId('versions')
      .getByRole('link', { name: /^Open/ })
      .first()
      .getAttribute('href');
    await page.goto(version!);
    await expect(page.getByTestId('breakdown')).toBeVisible();
    await expect(page.locator('button', { hasText: shown(orgToday) }).first()).toBeVisible();

    expect(errors, 'no console errors (no hydration mismatch)').toEqual([]);
    await context.close();
  });
}

/** The date is there on the first render and the form cannot be sent early or keep a stale alert. */
test('the pay form has its date from the first render and its notice follows the inputs', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const { page, context } = await sessionFrom(browser, baseURL!, MAKER_STATE);
  const errors = collectErrors(page);
  await page.goto(`/staff/people/${await personIdBySeat('POS-0011')}`);
  await page.getByRole('tab', { name: 'Pay', exact: true }).click();
  await page.getByRole('button', { name: 'Assign pay' }).click();
  const dialog = page.getByRole('dialog');
  // No waiting for an answer: the organisation's date is already in the field.
  await expect(
    dialog.locator('button', { hasText: shown(await orgTodayFromDb()) }).first(),
  ).toBeVisible({
    timeout: 1_000,
  });
  // Sending with the amount empty is refused with a notice...
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  const notice = dialog.getByText('Enter the annual pay and the date.');
  await expect(notice).toBeVisible();
  // ...which goes as soon as the inputs it complains about are valid.
  await dialog.getByLabel('Annual pay', { exact: true }).last().fill('600000');
  await expect(notice).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});
