import { expect, test } from '@playwright/test';
import { setTheme, settle } from '../auth/fixtures';
import { DATE_TEXT, expectScreen, type FixedText } from '../shared/screen';
import { importPerson, signInAdministrator } from './support';

/*
 * Pictures of access administration's own screens on the real site, after the flows of
 * `desktop.spec.ts` and `phone.spec.ts` (projects `real-site-access-screens` at 1440 px and
 * `real-site-access-screens-phone` at 360 px): Settings › Access, Settings › Roles, Your access and
 * the invitation screen, light and dark. Invented people only. Dates and clock times are made the
 * same length every day before a picture (they change with the run).
 */

const DAY_AND_TIME: FixedText[] = [
  ...DATE_TEXT,
  { pattern: /\b\d{1,2}:\d{2}(?:\s?[ap]\.?m\.?)?/i, to: '10:00 am' },
];

test.describe.configure({ mode: 'serial' });

for (const theme of ['light', 'dark'] as const) {
  test(`access administration screens (${theme})`, async ({ page, browser, baseURL }, info) => {
    test.setTimeout(300_000);
    const width = info.project.name.endsWith('phone') ? 'phone' : 'desktop';
    const person = {
      name: `Chitra Picture-${theme === 'light' ? 'Light' : 'Dark'}-${width === 'phone' ? 'Phone' : 'Desk'}`,
      email: `chitra.picture.${theme}.${width}@example.test`,
    };
    await importPerson(person.name, person.email);
    await setTheme(page, theme);
    await signInAdministrator(page);

    await page.goto('/staff/settings/roles');
    await expect(page.getByRole('heading', { name: 'Roles', level: 1 })).toBeVisible();
    await settle(page);
    await expectScreen(page, `access-roles-${theme}.png`);

    await page.goto('/staff/account/access');
    await expect(page.getByRole('heading', { name: 'Your access', exact: true })).toBeVisible();
    await settle(page);
    await expectScreen(page, `access-mine-${theme}.png`, { fixedText: DAY_AND_TIME });

    await page.goto('/staff/settings/access');
    await expect(page.getByRole('heading', { name: 'Access', level: 1 })).toBeVisible();
    await settle(page);
    await expectScreen(page, `access-list-${theme}.png`, { fixedText: DAY_AND_TIME });

    // A login for the person, and its invitation screen in a fresh, signed-out browser.
    await page.getByText('Without a login', { exact: true }).click();
    await page
      .getByTestId('person-without-login')
      .filter({ hasText: person.name, visible: true })
      .click();
    await page.getByTestId('create-one-login').click();
    const link = (await page.getByTestId('invitation-link').textContent())?.trim() ?? '';
    expect(link).toContain('/staff/invitation#');
    await page.getByTestId('links-done').click();

    const visitor = await browser.newContext({
      baseURL: baseURL!,
      viewport: page.viewportSize()!,
      reducedMotion: 'reduce',
    });
    try {
      const invitation = await visitor.newPage();
      await setTheme(invitation, theme);
      await invitation.goto(link);
      await expect(invitation.getByTestId('invitation-form')).toBeVisible();
      await expect(invitation.getByText(`Hello ${person.name}.`, { exact: false })).toBeVisible();
      await settle(invitation);
      await expectScreen(invitation, `access-invitation-${theme}.png`);
    } finally {
      await visitor.close();
    }
  });
}
