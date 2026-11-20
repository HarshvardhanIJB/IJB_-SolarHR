import { expect, test } from '../auth/fixtures';
import { randomPhone } from '../auth/db';
import { typeCode } from '../auth/flows';
import { latestOtp, otpCount } from '../auth/otp';
import { resumePdf } from './files';
import { ready, visitor } from './session';
import { closeHiringDb, restoreHiringSeed } from './support';
import type { FileChooser, Locator, Page } from '@playwright/test';

/*
 * The whole application, from the job page to the confirmation, with the keyboard alone: Tab to
 * reach each control, Enter and Space to use it, text typed. No mouse, no focus() shortcuts.
 */

test.afterAll(async () => {
  await restoreHiringSeed();
  await closeHiringDb();
});

/** Presses Tab until `target` has focus (at most `limit` times): proves it is reachable in order. */
async function tabTo(page: Page, target: Locator, limit = 60) {
  for (let i = 0; i < limit; i++) {
    if (await target.evaluate((el) => el === document.activeElement).catch(() => false)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target, 'reachable with Tab').toBeFocused();
}

test('apply for a role with the keyboard alone', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  await restoreHiringSeed();
  const { context, page } = await visitor(browser, baseURL!, false);
  // Listening from the start means the browser's file dialog is already intercepted when Enter is
  // pressed (subscribing at the last moment can race with the key press).
  const choosers: FileChooser[] = [];
  page.on('filechooser', (chooser) => choosers.push(chooser));

  await page.goto('/careers/quality-engineer-ahmedabad-demo');
  await ready(page);
  await tabTo(page, page.getByRole('link', { name: 'Apply now' }));
  await page.keyboard.press('Enter');

  // Phone verification: the existing candidate sign-in.
  await expect(page).toHaveURL(/\/candidate\/sign-in/, { timeout: 60_000 });
  await ready(page);
  const phone = randomPhone();
  const before = await otpCount(phone, 'verify');
  await tabTo(page, page.getByLabel('Mobile number'));
  await page.keyboard.type(phone.slice(3));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Enter your code' })).toBeVisible();
  await typeCode(page, await latestOtp(phone, 'verify', before));
  await expect(page).toHaveURL(/\/careers\/quality-engineer-ahmedabad-demo\/apply$/, {
    timeout: 90_000,
  });
  await ready(page);

  // Your details.
  await expect(page.getByRole('heading', { name: 'Your details' })).toBeVisible();
  await tabTo(page, page.getByLabel('Full name'));
  await page.keyboard.type('Kiran Demo-Keyboard');
  await page.keyboard.press('Enter');

  // Experience.
  await expect(page.getByRole('heading', { name: 'Your experience' })).toBeVisible();
  await tabTo(page, page.getByLabel('Total experience (years)'));
  await page.keyboard.type('5');
  await tabTo(page, page.getByLabel('Where do you live now?'));
  await page.keyboard.type('Ahmedabad');
  await tabTo(page, page.getByLabel('Notice period (days)'));
  await page.keyboard.type('15');
  await tabTo(page, page.getByRole('radio', { name: 'Yes' }));
  await page.keyboard.press('Space');
  await tabTo(page, page.getByLabel('How many years in solar EPC?'));
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');

  // Resume: the "Choose file" button opens the file chooser with Enter.
  await expect(page.getByRole('heading', { name: 'Your resume' })).toBeVisible();
  const choose = page.getByRole('button', { name: 'Choose file' }).first();
  await expect(choose).toBeEnabled();
  await tabTo(page, choose);
  await expect(choose).toBeFocused();
  // Count clicks that reach the file input, so a missing dialog can be told apart: the page did
  // not react (a product fault) or the dialog did not reach the test.
  await page.evaluate(() => {
    const w = window as unknown as { __fileClicks: number };
    w.__fileClicks = 0;
    document
      .querySelector('input[type="file"]')!
      .addEventListener('click', () => (w.__fileClicks += 1), true);
  });
  await page.keyboard.press('Enter');
  await expect
    .poll(
      async () => ({
        clicks: await page.evaluate(
          () => (window as unknown as { __fileClicks: number }).__fileClicks,
        ),
        dialogs: choosers.length,
      }),
      { message: 'Enter on "Choose file" opens the file dialog' },
    )
    .toEqual({ clicks: 1, dialogs: 1 });
  await choosers[0]!.setFiles({
    name: 'kiran-resume.pdf',
    mimeType: 'application/pdf',
    buffer: resumePdf(),
  });
  await expect(page.getByText('Uploaded')).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'Continue' }));
  await page.keyboard.press('Enter');

  // Consent.
  await expect(page.getByRole('heading', { name: 'Your consent' })).toBeVisible();
  await tabTo(page, page.getByRole('checkbox', { name: 'I agree' }));
  await page.keyboard.press('Space');
  await expect(page.getByRole('checkbox', { name: 'I agree' })).toBeChecked();
  await tabTo(page, page.getByRole('button', { name: 'Continue' }));
  await page.keyboard.press('Enter');

  // Review and submit.
  await expect(page.getByRole('heading', { name: 'Check and submit' })).toBeVisible();
  await tabTo(page, page.getByRole('button', { name: 'Submit application' }));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('application-confirmed')).toBeVisible();
  await tabTo(page, page.getByRole('link', { name: 'See my applications' }));
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('my-applications')).toContainText('Quality Engineer');
  await context.close();
});
