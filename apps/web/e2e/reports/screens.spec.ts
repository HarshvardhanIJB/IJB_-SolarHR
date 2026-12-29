import { readFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import ExcelJS from 'exceljs';
import { expect, expectNoAxeViolations, setTheme, settle, test, type Page } from '../auth/fixtures';
import { HR_STATE, LEAD_STATE, PREFIX } from './env';
import { closeReportsDb, makeFiles, removeBuilt } from './support';

/*
 * Two dashboards and two reports, each with a download, at the project's width (1440 and 360): words
 * and figures asserted, light and dark, WCAG 2.2 AA, no horizontal scroll. The manager's figures are
 * exact (their team is this group's own); HR's are checked against the list each number opens.
 */

test.afterAll(async () => {
  await closeReportsDb();
});

const TEAM = ['Lata Shah', 'Asha Pillai', 'Bala Menon', 'Chetan Iyer'];

async function sound(page: Page, name: string, rows?: Locator) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await setTheme(page, theme);
    await page.reload();
    await settle(page);
    // The sweep must not pass on a report that is still a skeleton.
    if (rows) await expect(rows.last()).toBeVisible();
    await expectNoAxeViolations(page, `${name} ${theme}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
      `${name} ${theme} scrolls sideways`,
    ).toBeLessThanOrEqual(0);
  }
}

/** A value shown in the report's rows: the table on a wide screen, the list on a phone. */
const inRows = (page: Page, text: string) =>
  page.getByTestId('report-table').getByText(text).filter({ visible: true });

const count = (page: Page) => page.getByTestId('report-count');

async function download(page: Page, click: () => Promise<void>) {
  const [file] = await Promise.all([page.waitForEvent('download'), click()]);
  return { name: file.suggestedFilename(), bytes: readFileSync((await file.path())!) };
}

async function sheet(bytes: Buffer): Promise<string[][]> {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(bytes as never);
  const rows: string[][] = [];
  book.worksheets[0]!.eachRow((row) => {
    rows.push((row.values as unknown[]).slice(1).map((v) => (v == null ? '' : String(v))));
  });
  return rows;
}

test.describe('a manager', () => {
  test.use({ storageState: LEAD_STATE });

  test('sees the team’s numbers, and each opens its list', async ({ page }) => {
    await page.goto('/staff/dashboard');
    await expect(page.getByRole('heading', { name: 'Dashboard' }).first()).toBeVisible();
    await expect(page.getByText('Every number opens the list behind it.')).toBeVisible();
    const headcount = page.getByTestId('tile-teamSize');
    await expect(headcount.getByText('Your team, with you', { exact: true })).toBeVisible();
    // The figure is written twice: the counting one and the one screen readers get.
    await expect(headcount.getByText('4', { exact: true }).first()).toBeVisible();
    const joined = page.getByTestId('tile-teamJoiners');
    await expect(joined.getByText('Joined, last 3 months', { exact: true })).toBeVisible();
    await expect(joined.getByText('1', { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId('tile-waiting').getByText('Waiting for you')).toBeVisible();
    // The manager has no HR or payroll numbers.
    await expect(page.getByTestId('tile-vacancies')).toHaveCount(0);
    await expect(page.getByTestId('tile-netPay')).toHaveCount(0);
    await sound(page, 'manager dashboard');

    await headcount.getByRole('link').click();
    await expect(page).toHaveURL(/\/staff\/reports\/people\.headcount/);
    await expect(count(page)).toHaveText('4 rows');
    for (const name of TEAM) await expect(inRows(page, `${name} Demo-Close`)).toBeVisible();
    await expect(inRows(page, 'Hari Kumar Demo-Close')).toHaveCount(0);
  });

  test('downloads the team list as Excel with those rows', async ({ page }) => {
    await page.goto('/staff/reports/people.headcount');
    await expect(page.getByRole('heading', { name: 'Headcount' }).first()).toBeVisible();
    await expect(count(page)).toHaveText('4 rows');
    await sound(page, 'headcount report');
    const file = await download(page, () => page.getByTestId('export-excel').click());
    expect(file.name).toMatch(/^people-headcount-\d{4}-\d{2}-\d{2}\.xlsx$/);
    const rows = await sheet(file.bytes);
    expect(rows[0]!.slice(0, 2)).toEqual(['Employee code', 'Name']);
    expect(rows.slice(1).map((r) => r[1])).toEqual(
      ['Asha Pillai', 'Bala Menon', 'Chetan Iyer', 'Lata Shah'].map((n) => `${n} Demo-Close`),
    );
    await expect(page.getByText('4 rows downloaded')).toBeVisible();
  });
});

test.describe('HR', () => {
  test.use({ storageState: HR_STATE });

  test('sees the organisation’s numbers, each the size of the list it opens', async ({ page }) => {
    await page.goto('/staff/dashboard');
    for (const label of [
      'Headcount',
      'Joiners this month',
      'Leavers this month',
      'Vacant seats',
      'Pending approvals, all',
      'Records blocking payroll',
    ])
      await expect(
        page.getByText(label, { exact: true }).filter({ visible: true }).first(),
      ).toBeVisible();
    await expect(
      page.getByText('Headcount by department').filter({ visible: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText('The hiring funnel joins this page with hiring analytics.'),
    ).toBeVisible();
    await sound(page, 'HR dashboard');

    const tile = page.getByTestId('tile-headcount').getByRole('link');
    const shown = (await tile.innerText()).match(/\d[\d,]*/)![0].replace(/,/g, '');
    expect(Number(shown)).toBeGreaterThanOrEqual(4);
    await tile.click();
    await expect(count(page)).toHaveText(`${shown} rows`);
  });

  test('has a PDF made by the worker and downloads it', async ({ page }) => {
    await page.goto('/staff/reports');
    await expect(page.getByRole('heading', { name: 'Reports' }).first()).toBeVisible();
    for (const title of ['Headcount', 'Attrition', 'Record completeness', 'Leave balances'])
      await expect(page.getByRole('link', { name: new RegExp(`^${title}`) })).toBeVisible();
    await sound(page, 'reports list');

    await page.getByRole('link', { name: /^Record completeness/ }).click();
    await expect(page.getByRole('heading', { name: 'Record completeness' }).first()).toBeVisible();
    // Numbers are masked: the employee code of this group's team, and nothing but the last four of a PAN.
    await expect(inRows(page, `${PREFIX}004`)).toBeVisible();
    await expect(inRows(page, 'XXXXXX').first()).toBeVisible();
    const rows = page.getByTestId('report-table').locator('li, tbody tr').filter({ visible: true });
    await sound(page, 'records report', rows);

    await page.getByTestId('export-pdf').click();
    await expect(page.getByText(/is being made/)).toBeVisible();
    const file = page.getByTestId('report-file').first();
    await expect(file).toContainText('Record completeness (PDF)');
    await makeFiles();
    await page.reload();
    await expect(file.getByText('Ready', { exact: true })).toBeVisible();
    const made = await download(page, () => file.getByRole('button', { name: 'Download' }).click());
    expect(made.name).toMatch(/^people-records-\d{4}-\d{2}-\d{2}\.pdf$/);
    expect(made.bytes.subarray(0, 4).toString()).toBe('%PDF');
  });
});

/*
 * The report builder (WP-61a): HR builds a report, shares and schedules it; the manager opens the
 * same report and gets the team only; a dashboard tile shows its count. Each width has its own
 * names, in brackets so that one width's name is never part of the other's.
 */
const builtName = () => `Team by department (${test.info().project.name})`;
const boardName = () => `Board (${test.info().project.name})`;

/**
 * The built report's rows, at either width. A sweep names them because it waits for the rows that
 * are in the page to fade in, and passes at once while there are none yet.
 */
const builtRows = (page: Page) =>
  page.getByTestId('builder-table').locator('li, tbody tr').filter({ visible: true });

test.describe('HR builds a report', () => {
  test.use({ storageState: HR_STATE });

  test('saves, shares, downloads and schedules it, and puts it on a dashboard', async ({
    page,
  }) => {
    // A second try starts clean: two reports of one name would hide what failed the first.
    await removeBuilt({ report: builtName(), board: boardName() });
    await page.goto('/staff/reports');
    await page.getByTestId('new-report').click();
    await expect(page.getByTestId('builder-count')).toBeVisible();
    await page.getByRole('combobox', { name: 'Group by' }).click();
    await page.getByRole('option', { name: 'Department', exact: true }).click();
    await page.getByTestId('builder-preview').click();
    await expect(page.getByTestId('builder-table')).toBeVisible();
    await sound(page, 'report builder', builtRows(page));
    await page.getByRole('combobox', { name: 'Group by' }).click();
    await page.getByRole('option', { name: 'Department', exact: true }).click();
    await page.getByTestId('builder-name').fill(builtName());
    await page.getByTestId('builder-save').click();
    await expect(page.getByRole('heading', { name: builtName() }).first()).toBeVisible();
    await expect(page.getByTestId('builder-count')).toBeVisible();

    await page.getByTestId('saved-share').click();
    await page.getByRole('checkbox', { name: 'Hiring manager' }).check();
    await page.getByTestId('share-save').click();
    await expect(page.getByText('Sharing saved')).toBeVisible();

    const file = await download(page, () => page.getByTestId('builder-export-csv').click());
    expect(file.name).toMatch(/\.csv$/);
    expect(file.bytes.toString('utf8')).toContain('Department,Count');

    await page.getByTestId('schedule-add').click();
    await expect(page.getByTestId('schedule-list')).toContainText('Every Monday at 09:00');
    await sound(page, 'saved report', builtRows(page));

    await page.goto('/staff/reports/boards');
    await page.getByTestId('board-name').fill(boardName());
    await page.getByTestId('board-create').click();
    await page.getByTestId('add-tile').click();
    await page.getByRole('combobox', { name: 'Saved report' }).click();
    await page.getByRole('option', { name: builtName() }).click();
    await page.getByTestId('tile-save').click();
    await expect(page.getByTestId('tile-number')).toHaveText(/^\d[\d,]*$/);
    await sound(page, 'dashboard of my own', page.getByTestId('tile-number'));
  });
});

test.describe('a manager opens the shared report', () => {
  test.use({ storageState: LEAD_STATE });

  test('gets the team’s rows only, in the screen and in the file', async ({ page }) => {
    await page.goto('/staff/reports');
    await page.getByTestId('saved-list').getByRole('link', { name: builtName() }).click();
    await expect(page.getByText('Shown with your own access')).toBeVisible();
    await expect(page.getByTestId('builder-table')).toBeVisible();
    await expect(page.getByTestId('saved-share')).toHaveCount(0);
    const file = await download(page, () => page.getByTestId('builder-export-csv').click());
    const counted = file.bytes
      .toString('utf8')
      .trim()
      .split('\r\n')
      .slice(1)
      .reduce((sum, line) => sum + Number(line.split(',').at(-1)), 0);
    expect(counted).toBe(TEAM.length);
  });
});
