import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { expectNoAxeViolations, setTheme, settle } from '../auth/fixtures';
import { open, session } from '../payroll-outputs/helpers';
import {
  ENGAGE_HR_STATE,
  THANKS,
  announcementTitle,
  askerState,
  departmentName,
  personName,
  surveyTitle,
  type Lane,
} from './env';
import { closeEngagementDb, readIds } from './support';

/*
 * The package's flows, at 1440 px (`engage`) and at 360 px (`engage-phone`): thank a colleague from
 * the home page; answer an anonymous survey and read what it says first; close it as HR and read
 * results with nobody named; publish an announcement, acknowledge it and see the report.
 */
test.describe.configure({ mode: 'serial' });
test.afterAll(async () => {
  await closeEngagementDb();
});

const laneOf = (info: TestInfo): Lane => (info.project.name.endsWith('phone') ? 'phone' : 'wide');

async function asPerson(
  browser: Browser,
  baseURL: string,
  state: string,
  lane: Lane,
  work: (page: Page) => Promise<void>,
) {
  const size = lane === 'phone' ? { width: 360, height: 780 } : { width: 1440, height: 900 };
  const { context, page } = await session(browser, baseURL, state, size);
  try {
    await work(page);
  } finally {
    await context.close();
  }
}

/**
 * The accessibility sweep of a screen at rest: nothing under the pointer (the primary button's hover
 * colour is a known design-system contrast finding) and nothing still fading in.
 */
const expectReadable = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await settle(page);
  await expectNoAxeViolations(page, name);
};

const noSidewaysScroll = async (page: Page, name: string) => {
  const over = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(over, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
};

test('a colleague is thanked from the home page', async ({ browser, baseURL }, info) => {
  const lane = laneOf(info);
  const words = `${THANKS} ${lane} ${info.retry}`;
  await asPerson(browser, baseURL!, askerState(lane), lane, async (page) => {
    await open(page, '/staff');
    const card = page.getByTestId('home-recognition');
    await card.getByRole('button', { name: 'Thank a colleague' }).click();
    const dialog = page.getByRole('dialog', { name: 'Thank a colleague' });
    await expect(dialog.getByText('Everyone in the company can read it.')).toBeVisible();
    await dialog.getByRole('combobox', { name: 'Colleague' }).click();
    await page.getByPlaceholder('Search by name').fill(personName(lane, 2));
    await page.getByRole('option', { name: new RegExp(personName(lane, 2)) }).click();
    await dialog.getByRole('combobox', { name: 'Company value' }).click();
    await page.getByRole('option', { name: 'One team' }).click();
    await dialog.getByRole('textbox', { name: 'What did they do?' }).fill(words);
    await dialog.getByRole('button', { name: 'Send thanks' }).click();
    await expect(page.getByText('Your thanks was sent')).toBeVisible();
    const mine = card.getByTestId('feed-item').filter({ hasText: words });
    await expect(mine).toContainText(`${personName(lane, 1)} thanked ${personName(lane, 2)}`);
    await expect(mine).toContainText('One team');
    await noSidewaysScroll(page, 'home');
    await mine.getByRole('link').first().click();
    await expect(
      page.getByRole('heading', { level: 1, name: `Recognition of ${personName(lane, 2)}` }),
    ).toBeVisible();
    await expect(page.getByTestId('feed')).toContainText(words);
    await expectReadable(page, `recognition ${lane}`);
  });
});

test('an anonymous survey says what it keeps, then takes one answer', async ({
  browser,
  baseURL,
}, info) => {
  const lane = laneOf(info);
  await asPerson(browser, baseURL!, askerState(lane), lane, async (page) => {
    await setTheme(page, lane === 'phone' ? 'dark' : 'light');
    await open(page, '/staff/surveys');
    const row = page.getByTestId('my-survey').filter({ hasText: surveyTitle(lane) });
    await expect(row).toContainText('Anonymous');
    await row.getByRole('link', { name: 'Answer' }).click();
    const notice = page.getByTestId('survey-notice');
    await expect(notice).toContainText('Your answer is anonymous');
    await expect(notice).toContainText('Kept with your answer');
    await expect(notice).toContainText(departmentName(lane));
    await expect(notice).toContainText('only for groups of at least 5 people');
    await expectReadable(page, `survey notice ${lane}`);
    await notice.getByRole('button', { name: 'Start' }).click();
    const question = page.getByTestId('question');
    await expect(question).toContainText('Question 1 of 3');
    await question.getByRole('radio', { name: '2', exact: true }).click();
    await noSidewaysScroll(page, 'question');
    await expectReadable(page, `survey question ${lane}`);
    await question.getByRole('button', { name: 'Next' }).click();
    await question.getByRole('radio', { name: 'More training' }).click();
    await question.getByRole('button', { name: 'Next' }).click();
    await question.getByRole('textbox', { name: 'Your words' }).fill('Shade at the laydown yard.');
    await question.getByRole('button', { name: 'Send my answer' }).click();
    await expect(page.getByRole('heading', { name: 'Thank you' })).toBeVisible();
    await open(page, '/staff/surveys');
    await expect(
      page.getByTestId('my-survey').filter({ hasText: surveyTitle(lane) }),
    ).toContainText('Answered');
  });
});

test('HR reads the results once the survey is closed, and nobody is named', async ({
  browser,
  baseURL,
}, info) => {
  const lane = laneOf(info);
  const { surveyId } = readIds()[lane];
  await asPerson(browser, baseURL!, ENGAGE_HR_STATE, lane, async (page) => {
    await open(page, `/staff/surveys/manage/${surveyId}/results`);
    await expect(page.getByText('Results come when the survey closes')).toBeVisible();
    await expect(page.getByTestId('result')).toHaveCount(0);
    await open(page, `/staff/surveys/manage/${surveyId}`);
    await page.getByRole('button', { name: 'Close now' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Close now' }).click();
    await expect(page.getByText('The survey is closed')).toBeVisible();
    await page.getByRole('link', { name: 'See results' }).click();
    await expect(page.getByText('Anonymous: groups under 5 are never shown')).toBeVisible();
    await expect(page.getByText('6 of 6 answered')).toBeVisible();
    const month = page.getByTestId('result').filter({ hasText: 'How has your month been?' });
    await expect(month.getByTestId('result-total')).toHaveText('Average 3.7 of 5');
    await expect(month.getByTestId('breakdown')).toContainText(departmentName(lane));
    await expect(page.getByTestId('result-texts')).toContainText('Shade at the laydown yard.');
    const words = await page.locator('main').innerText();
    for (let n = 1; n <= 6; n += 1) expect(words).not.toContain(personName(lane, n));
    await noSidewaysScroll(page, 'results');
    await expectReadable(page, `results ${lane}`);
  });
});

test('an announcement is published, acknowledged and reported', async ({
  browser,
  baseURL,
}, info) => {
  const lane = laneOf(info);
  const title = announcementTitle(lane, info.retry);
  await asPerson(browser, baseURL!, ENGAGE_HR_STATE, lane, async (page) => {
    await open(page, '/staff/announcements/manage/new');
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(title);
    await page.getByRole('textbox', { name: 'Text' }).fill('The main gate opens at 7 from Monday.');
    await page.getByRole('switch', { name: 'Ask people to acknowledge' }).click();
    await page.getByRole('combobox', { name: 'Departments' }).click();
    await page.getByPlaceholder('Search', { exact: true }).fill(departmentName(lane));
    await page.getByRole('option', { name: departmentName(lane) }).click();
    await page.keyboard.press('Escape');
    await noSidewaysScroll(page, 'announcement form');
    await expectReadable(page, `announcement form ${lane}`);
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Publish' }).click();
    await expect(page.getByText('The announcement is published')).toBeVisible();
  });
  await asPerson(browser, baseURL!, askerState(lane), lane, async (page) => {
    await open(page, '/staff/announcements');
    const row = page.getByTestId('announcement-row').filter({ hasText: title });
    await expect(row).toContainText('To acknowledge');
    await row.getByRole('link', { name: title }).click();
    await expect(page.getByTestId('announcement-body')).toContainText('main gate opens at 7');
    await page.getByRole('button', { name: 'I have read this' }).click();
    await expect(page.getByTestId('announcement-acknowledged')).toContainText('Acknowledged');
    await noSidewaysScroll(page, 'announcement');
    await expectReadable(page, `announcement ${lane}`);
  });
  await asPerson(browser, baseURL!, ENGAGE_HR_STATE, lane, async (page) => {
    await open(page, '/staff/announcements/manage');
    const row = page.getByTestId('managed-announcement').filter({ hasText: title });
    await expect(row).toContainText('1 of 6 acknowledged');
    await row.getByRole('link', { name: title }).click();
    await expect(page.getByText('5 people have not acknowledged')).toBeVisible();
    const mine = page
      .getByTestId('read-report')
      .getByRole('listitem')
      .filter({
        hasText: personName(lane, 1),
      });
    await expect(mine).toContainText('Acknowledged');
    await noSidewaysScroll(page, 'report');
  });
});
