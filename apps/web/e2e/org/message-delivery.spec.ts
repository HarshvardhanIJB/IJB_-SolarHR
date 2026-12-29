import { expect, expectNoAxeViolations, test } from '../auth/fixtures';
import { closeOrgDb, removeCompanyTestAdmins } from './db';
import { newSession } from './session';

/*
 * The main flow of message delivery and the calendar feed: an administrator sees that no channel is
 * set up and registers, then removes, an SMS template; the same person turns their calendar feed on,
 * reads it without any sign-in, and turns it off. Invented data only.
 */

test.afterAll(async () => {
  await removeCompanyTestAdmins();
  await closeOrgDb();
});

test('message delivery settings and a personal calendar feed', async ({
  browser,
  baseURL,
  request,
}) => {
  // The name ends in "Demo-Company" so that the role is taken away afterwards.
  const { context, page } = await newSession(browser, baseURL!, 'Meera Msg Demo-Company', [
    'admin',
  ]);

  await page.goto('/staff/settings/messages');
  await expect(page.getByRole('heading', { name: 'Message delivery' })).toBeVisible();
  const email = page.getByTestId('channel-email');
  await expect(email).toContainText('Not set up');
  await expect(email.getByRole('button', { name: 'Send a test message to myself' })).toBeDisabled();

  const testRow = page.getByTestId('template-core.notifications.test-sms');
  await expect(testRow).toContainText('No template registered');
  await testRow.getByRole('button', { name: 'Set template' }).click();
  await page.getByLabel('Template id').fill('1107000000000000001');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(testRow).toContainText('1107000000000000001');
  await testRow.getByRole('button', { name: 'Remove' }).click();
  await expect(testRow).toContainText('No template registered');
  await expectNoAxeViolations(page, 'message delivery');

  await page.goto('/staff/account/security');
  const state = page.getByTestId('calendar-feed-state');
  await expect(state).toHaveText('The feed is off.');
  await page.getByRole('button', { name: 'Turn on' }).click();
  const address = await page.getByLabel('Your calendar address').inputValue();
  await expectNoAxeViolations(page, 'calendar feed');

  const path = new URL(address).pathname;
  const feed = await request.get(path);
  expect(feed.status()).toBe(200);
  expect(await feed.text()).toContain('BEGIN:VCALENDAR');

  await page.getByRole('button', { name: 'Turn off' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Turn off' }).click();
  await expect(state).toHaveText('The feed is off.');
  expect((await request.get(path)).status()).toBe(404);

  await context.close();
});
