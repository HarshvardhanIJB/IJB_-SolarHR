import { expect, expectNoAxeViolations, setTheme, settle, test, type Theme } from './fixtures';

// The front page: a welcome with the three ways in, at 1440 (`auth`) and 360 px (`auth-phone`).

test('home: three ways in and a quiet link to the showcase, no health call', async ({
  page,
  request,
}) => {
  const calls: string[] = [];
  page.on('request', (r) => r.url().includes('/api/trpc') && calls.push(r.url()));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'SolarHR' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Staff sign in' })).toHaveAttribute(
    'href',
    '/staff/sign-in',
  );
  await expect(
    page.getByRole('link', { name: 'Applying for a job? Sign in with your phone' }),
  ).toHaveAttribute('href', '/candidate/sign-in');
  await expect(page.getByRole('link', { name: 'See open positions' })).toHaveAttribute(
    'href',
    '/careers',
  );
  await expect(page.getByRole('link', { name: 'Design showcase' })).toHaveAttribute(
    'href',
    '/showcase',
  );
  // Demo mode is off here: no demo hint.
  await expect(page.getByTestId('home-demo-hint')).toHaveCount(0);
  await settle(page);
  expect(calls).toEqual([]);
  expect((await request.get('/api/health')).status()).toBe(200);
});

test('home: keyboard only, from the first tab to the sign-in screen', async ({ page }) => {
  await page.goto('/');
  await settle(page);
  await page.keyboard.press('Tab');
  // Tab until the staff link has focus (the skip link or logo may come first), within a few steps.
  for (let i = 0; i < 6; i += 1) {
    if (await page.getByTestId('home-staff').evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(page.getByTestId('home-staff')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/staff\/sign-in$/);
});

for (const theme of ['light', 'dark'] as Theme[]) {
  test(`home: screen and accessibility (${theme})`, async ({ page }, testInfo) => {
    await setTheme(page, theme);
    await page.goto('/');
    await settle(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await expectNoAxeViolations(page, `home ${theme} ${testInfo.project.name}`);
    await expect(page).toHaveScreenshot(`home-${theme}.png`, { fullPage: true });
  });
}
