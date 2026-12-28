import type { Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { restoreServerClock, setServerClockIst } from './clock';
import {
  acceptNoticeOf,
  closeAttendanceDb,
  flagLocationFromTwentieth,
  refuseLocationFromTwentieth,
  resetAttendanceData,
} from './db';
import { EMPLOYEE_STATE, MANAGER_STATE } from './env';

/*
 * Where attendance happened, on a 375 px phone: the employee reads the location notice before the
 * first position is stored, punches in outside the office, punches on duty and records a check-in
 * with a photo; the reporting manager then sees the site's day drawn from the stored shapes. No
 * screen scrolls sideways, and the buttons to press are wide enough for a thumb.
 */

/** A 2 by 2 PNG; the screen turns whatever is chosen into a JPEG. */
const PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGOwyp4DRAwQCgAhogUFucVKvQAAAABJRU5ErkJggg==',
  'base64',
);
/** About 11 km from the office: outside its boundary. */
const AWAY = { latitude: 18.62, longitude: 73.95, accuracy: 20 };

test.beforeAll(async () => {
  await resetAttendanceData();
  await flagLocationFromTwentieth();
});

test.afterAll(async () => {
  restoreServerClock();
  await resetAttendanceData();
  await closeAttendanceDb();
});

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.locator('html[data-hydrated]').waitFor({ state: 'attached' });
}

async function fits(page: Page) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(0);
}

/** A button for one thumb: most of the screen's width and at least 44 px tall. */
async function thumbSized(page: Page, testId: string) {
  const box = (await page.getByTestId(testId).boundingBox())!;
  expect(box.width).toBeGreaterThan(260);
  expect(box.height).toBeGreaterThanOrEqual(44);
}

test('the notice, a punch outside, a field day with a check-in, and the manager’s view', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  setServerClockIst('2026-11-23', '09:00');
  const phone = {
    baseURL: baseURL!,
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    reducedMotion: 'reduce' as const,
  };
  const employee = await browser.newContext({
    ...phone,
    storageState: EMPLOYEE_STATE,
    geolocation: AWAY,
    permissions: ['geolocation'],
  });
  const page = await employee.newPage();

  await open(page, '/staff/attendance');
  await expect(page.getByTestId('capture-notice')).toContainText(
    'stored only once you accept the location notice',
  );
  await expect(page.getByRole('heading', { name: 'Field check-ins' })).toHaveCount(0);
  await fits(page);
  await thumbSized(page, 'punch-button');

  await page.getByTestId('punch-button').click();
  const notice = page.getByRole('dialog', { name: 'Before your location is stored' });
  await expect(notice).toContainText('deleted after 90 days');
  await expect(notice).toContainText('You, your reporting manager and HR can see it');
  await fits(page);
  await page.getByTestId('notice-accept').click();
  await expect(page.getByText('Punched in at 09:00')).toBeVisible();

  setServerClockIst('2026-11-23', '10:00');
  await open(page, '/staff/attendance');
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched out at 10:00')).toBeVisible();

  setServerClockIst('2026-11-23', '10:30');
  await open(page, '/staff/attendance');
  await page.getByRole('radio', { name: 'On duty' }).click();
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Punched in at 10:30')).toBeVisible();

  setServerClockIst('2026-11-23', '12:00');
  await open(page, '/staff/attendance');
  await expect(page.getByRole('heading', { name: 'Field check-ins' })).toBeVisible();
  await expect(page.getByText('nothing is captured between check-ins')).toBeVisible();
  await page.getByLabel('Place', { exact: true }).fill('Demo substation gate');
  await page
    .getByLabel('Note', { exact: true })
    .fill('Met the utility engineer about the metering');
  await page
    .getByTestId('check-in-photo-input')
    .setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: PICTURE });
  await expect(page.getByRole('button', { name: 'Remove photo' })).toBeVisible();
  await thumbSized(page, 'check-in-button');
  await fits(page);
  await page.getByTestId('check-in-button').click();
  await expect(page.getByText('Checked in at 12:00')).toBeVisible();
  await expect(page.getByRole('button', { name: 'View photo' })).toBeVisible();
  await fits(page);

  // The person's own day: the check-in beside the punches, and where each was.
  await page.locator('[data-day="2026-11-23"] button').first().click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByText('Demo substation gate')).toBeVisible();
  await sheet.getByTestId('show-where').click();
  await expect(sheet.getByTestId('places-drawing')).toBeVisible();
  await expect(sheet.getByTestId('place-point')).toHaveCount(4);
  await expect(sheet.getByTestId('places-list')).toContainText('18.62000, 73.95000');
  await fits(page);
  await employee.close();

  const manager = await browser.newContext({ ...phone, storageState: MANAGER_STATE });
  const view = await manager.newPage();
  await open(view, '/staff/attendance/locations');
  await view.getByRole('combobox', { name: 'Site' }).click();
  await view.getByRole('option', { name: 'Pune Head Office' }).click();
  await view.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(view.getByTestId('places-drawing')).toBeVisible();
  await expect(view.getByTestId('fence').first()).toBeVisible();
  const list = view.getByTestId('places-list');
  await expect(list).toContainText('Sameer Demo-Patil');
  await expect(list).toContainText('Outside');
  await expect(list).toContainText('Demo substation gate');
  await fits(view);
  await manager.close();
});

test('a punch or check-in without a location says so, also when the prompt is never answered', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(120_000);
  setServerClockIst('2026-11-24', '09:00');
  // No permission is given, so the browser refuses the position at once.
  const employee = await browser.newContext({
    baseURL: baseURL!,
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    reducedMotion: 'reduce',
    storageState: EMPLOYEE_STATE,
  });
  const page = await employee.newPage();
  await open(page, '/staff/attendance');
  await page.getByRole('radio', { name: 'On duty' }).click();
  await page.getByTestId('punch-button').click();
  // The notice was accepted in the test above; where it was not, it is accepted here.
  const notice = page.getByTestId('notice-accept');
  const done = page.getByText('No location was recorded.');
  await expect(notice.or(done)).toBeVisible();
  if (await notice.isVisible()) await notice.click();
  await expect(done).toBeVisible();
  await expect(page.getByText('Punched in at 09:00')).toBeVisible();

  // A check-in refused a position says the same. A fresh page, so that no earlier message is left.
  setServerClockIst('2026-11-24', '09:30');
  await open(page, '/staff/attendance');
  await page.getByLabel('Place', { exact: true }).fill('Demo records office');
  await page.getByTestId('check-in-button').click();
  await expect(page.getByText('Checked in at 09:30')).toBeVisible();
  await expect(page.getByText('No location was recorded.')).toBeVisible();

  // A browser that asks and is ignored never calls back.
  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = () => undefined;
  });
  setServerClockIst('2026-11-24', '18:00');
  await open(page, '/staff/attendance');
  await page.getByTestId('punch-button').click();
  await expect(page.getByText('Waiting for your location')).toBeVisible();
  await fits(page);
  await expect(page.getByText('Punched out at 18:00')).toBeVisible({ timeout: 40_000 });
  await expect(page.getByText('No location was recorded.')).toBeVisible();
  await employee.close();
});

test('the home punch card speaks in the same words: no location, a poor one, waiting and each refusal', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await acceptNoticeOf('POS-0005');
  /** A fresh phone on the home page, so that no earlier message is left; `position` is what it can read. */
  const home = async (position?: { latitude: number; longitude: number; accuracy: number }) => {
    const context = await browser.newContext({
      baseURL: baseURL!,
      viewport: { width: 375, height: 812 },
      hasTouch: true,
      reducedMotion: 'reduce',
      storageState: EMPLOYEE_STATE,
      ...(position ? { geolocation: position, permissions: ['geolocation'] } : {}),
    });
    const page = await context.newPage();
    return {
      context,
      page,
      button: page.getByTestId('home-punch-button'),
      async open() {
        await open(page, '/staff');
      },
    };
  };
  const office = { latitude: 18.5204, longitude: 73.8567, accuracy: 10 };

  // Under "flag" the punch goes through, and says what it lacks.
  setServerClockIst('2026-11-25', '09:00');
  let phone = await home();
  await phone.open();
  await phone.button.click();
  await expect(phone.page.getByText('No location was recorded.')).toBeVisible();
  await fits(phone.page);
  await phone.context.close();

  setServerClockIst('2026-11-25', '10:00');
  phone = await home({ ...AWAY, accuracy: 900 });
  await phone.open();
  await phone.button.click();
  await expect(phone.page.getByText('Your location was too inaccurate to check.')).toBeVisible();
  await phone.context.close();

  setServerClockIst('2026-11-25', '11:00');
  phone = await home();
  await phone.page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = () => undefined;
  });
  await phone.open();
  await phone.button.click();
  await expect(phone.page.getByText('Waiting for your location')).toBeVisible();
  await fits(phone.page);
  await expect(phone.page.getByText('No location was recorded.')).toBeVisible({ timeout: 40_000 });
  await phone.context.close();

  // Under "refuse" each refusal says why.
  await refuseLocationFromTwentieth();
  setServerClockIst('2026-11-25', '12:00');
  phone = await home();
  await phone.open();
  await phone.button.click();
  await expect(
    phone.page.getByText('Your position could not be read accurately enough.'),
  ).toBeVisible();
  await phone.context.close();

  phone = await home(AWAY);
  await phone.open();
  await phone.button.click();
  await expect(
    phone.page.getByText('You are outside your work location, so this punch was not recorded.'),
  ).toBeVisible();
  await phone.context.close();

  // A screen left open while the punch was made elsewhere.
  const stale = await home(office);
  await stale.open();
  await expect(stale.button).toBeVisible();
  phone = await home(office);
  await phone.open();
  await phone.button.click();
  await expect(phone.page.getByText('Punched out at')).toBeVisible();
  await phone.context.close();
  await stale.button.click();
  await expect(stale.page.getByText('Your punch status changed on another device.')).toBeVisible();
  await stale.context.close();
});
