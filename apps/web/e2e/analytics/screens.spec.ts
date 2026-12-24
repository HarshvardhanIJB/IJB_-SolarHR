import type { Browser, Page } from '@playwright/test';
import { expect, test } from '../auth/fixtures';
import { axeBothThemes, ready } from '../hiring/session';
import { ANALYTICS_HR_STATE, ANALYTICS_MANAGER_STATE, detail, overview } from './env';
import { readEnv } from './support';

/*
 * The analytics screens with known data, at 1440 px (project `analytics`) and 360 px
 * (`analytics-phone`): the words and figures, the rows behind them, what another viewer sees, WCAG
 * 2.2 AA in both themes and no sideways scrolling. Nothing here changes data.
 */

async function open(
  browser: Browser,
  state: string,
  path: string,
  use: { viewport: { width: number; height: number } | null },
): Promise<Page> {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL!,
    storageState: state,
    viewport: use.viewport,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.goto(path);
  await ready(page);
  return page;
}

const tile = (page: Page, name: RegExp) =>
  page.getByTestId('hiring-analytics').getByRole('link', { name });
const listed = (page: Page) => page.getByTestId('figure-list');

async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    'the page scrolls sideways',
  ).toBe(true);
}

test('HR reads the five measures for every requisition', async ({ browser, viewport }) => {
  const page = await open(browser, ANALYTICS_HR_STATE, overview(), { viewport });
  await expect(page.getByRole('heading', { level: 1, name: 'Hiring analytics' })).toBeVisible();
  const fill = tile(page, /Time to fill/);
  await expect(fill).toContainText('15 days');
  await expect(fill).toContainText('Median of 2 requisitions filled');
  await expect(fill).toContainText('Time to join: Not measured');
  await expect(tile(page, /Stage conversion/)).toContainText('25%');
  await expect(tile(page, /Stage conversion/)).toContainText(
    '1 of 4 applications received have been hired',
  );
  await expect(tile(page, /Source quality/)).toContainText('Applications received, from 2 sources');
  await expect(tile(page, /Offer acceptance/)).toContainText('66.7%');
  await expect(tile(page, /Offer acceptance/)).toContainText('2 accepted of 3 decided offers');
  await expect(tile(page, /Cost per hire/)).toContainText('₹5,000');
  await expect(tile(page, /Cost per hire/)).toContainText('₹10,000 on 2 hires');
  await expect(page.getByRole('heading', { name: 'How this is counted' })).toBeVisible();
  await fits(page);
  await axeBothThemes(page, 'analytics overview');
  await page.context().close();
});

// One test a screen: each is checked in both themes, which takes most of its time.

test('time to fill opens from the overview, with the rows behind each number', async ({
  browser,
  viewport,
}) => {
  const page = await open(browser, ANALYTICS_HR_STATE, overview(), { viewport });
  await tile(page, /Time to fill/).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Time to fill' })).toBeVisible();
  await expect(listed(page)).toContainText('REQ/E2E-AN/0001');
  await expect(listed(page)).toContainText('20 days');
  await expect(listed(page)).toContainText('REQ/E2E-AN/0002');
  await expect(listed(page)).toContainText('10 days');
  await page.getByRole('link', { name: 'Requisitions at Engineering & Design: 1' }).click();
  await expect(listed(page)).toContainText('REQ/E2E-AN/0001');
  await expect(listed(page)).not.toContainText('REQ/E2E-AN/0002');
  await fits(page);
  await axeBothThemes(page, 'analytics time to fill');
  await page.context().close();
});

test('source quality lists the applications behind a number', async ({ browser, viewport }) => {
  const page = await open(browser, ANALYTICS_HR_STATE, detail('sources'), { viewport });
  await page.getByRole('link', { name: 'Applications from Job board: 3' }).click();
  await expect(listed(page)).toContainText('Bala Demo-Rejected');
  await expect(listed(page)).toContainText('Chitra Demo-Accepted');
  await expect(listed(page)).not.toContainText('Asha Demo-Hired');
  await fits(page);
  await axeBothThemes(page, 'analytics sources');
  await page.context().close();
});

test('stage conversion lists those who moved on', async ({ browser, viewport }) => {
  const page = await open(browser, ANALYTICS_HR_STATE, detail('conversion'), { viewport });
  await page.getByRole('link', { name: 'Moved on at New: 2' }).click();
  await expect(listed(page)).toContainText('Asha Demo-Hired');
  await expect(listed(page)).toContainText('Chitra Demo-Accepted');
  await expect(listed(page)).not.toContainText('Dinesh Demo-Declined');
  await fits(page);
  await axeBothThemes(page, 'analytics conversion');
  await page.context().close();
});

test('offer acceptance lists the declined offers', async ({ browser, viewport }) => {
  const page = await open(browser, ANALYTICS_HR_STATE, detail('acceptance'), { viewport });
  await tile(page, /Declined/).click();
  await expect(listed(page)).toContainText('Dinesh Demo-Declined');
  await expect(listed(page)).not.toContainText('Chitra Demo-Accepted');
  await axeBothThemes(page, 'analytics acceptance');
  await page.context().close();
});

test('cost per hire shows the total and the recorded costs', async ({ browser, viewport }) => {
  const page = await open(browser, ANALYTICS_HR_STATE, detail('cost'), { viewport });
  await expect(tile(page, /Total cost/)).toContainText('₹10,000');
  await expect(page.getByTestId('recorded-costs')).toContainText('₹8,000');
  await fits(page);
  await axeBothThemes(page, 'analytics cost');
  await page.context().close();
});

test('a hiring manager sees their own requisition and nobody else’s rows', async ({
  browser,
  viewport,
}) => {
  const { requisitionB } = readEnv();
  const page = await open(browser, ANALYTICS_MANAGER_STATE, overview(), { viewport });
  await expect(tile(page, /Time to fill/)).toContainText('20 days');
  await expect(tile(page, /Stage conversion/)).toContainText(
    '1 of 2 applications received have been hired',
  );
  await expect(tile(page, /Offer acceptance/)).toContainText('1 accepted of 1 decided offers');
  await expect(tile(page, /Cost per hire/)).toContainText('₹8,000 on 1 hire');

  await page.goto(detail('conversion'));
  await ready(page);
  await expect(listed(page)).toContainText('Asha Demo-Hired');
  await expect(page.getByTestId('hiring-analytics')).not.toContainText('Demo-Accepted');

  await page.goto(detail('time-to-fill', `&requisitionId=${requisitionB}`));
  await ready(page);
  await expect(listed(page)).toContainText('No rows behind this figure.');
  await expect(page.getByTestId('hiring-analytics')).not.toContainText('REQ/E2E-AN/0002');

  await page.goto(detail('cost'));
  await ready(page);
  await expect(page.getByRole('button', { name: 'Record a cost' })).toHaveCount(0);
  await page.context().close();
});
