import { randomBytes } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { clearPhoneRateLimit } from '../auth/db';
import { signInCandidate } from './candidate';
import { query, closeHiringDb } from './support';
import { closeWithEscape } from '../org-chart/helpers';
import { ready } from './session';
import { expectPickedDate, expectScreen } from '../shared/screen';

/*
 * Every new staff and public screen: WCAG 2.2 AA (axe) with no violations and a visual baseline,
 * in light and dark, at 1440 px (project `hiring`) and 360 px (project `hiring-phone`), including
 * the hover, selected and open states of this package's own components. The screens show the demo
 * data the setup restored, so they are the same every run. Nothing here changes data except one
 * empty draft for a vacant seat (idempotent) that the wizard steps are checked on.
 */

test.afterAll(async () => {
  await closeHiringDb();
});

const THEMES = ['light', 'dark'] as const;
const DEMO_OPENING = '/careers/quality-engineer-ahmedabad-demo';
/** The demo opening closes at the end of next year; the saved pictures say 2027. */
const CLOSING_DATE = [{ pattern: /\b31 Dec \d{4}\b/, to: '31 Dec 2027' }];

async function axe(page: Page, name: string) {
  await ready(page);
  await expectNoAxeViolations(page, name);
}

async function check(page: Page, name: string, theme: string, options: { shot?: boolean } = {}) {
  await ready(page);
  await axe(page, `${name} ${theme}`);
  if (options.shot !== false) {
    await expectScreen(page, `${name}-${theme}.png`, { fixedText: CLOSING_DATE });
  }
}

const requisitionId = async (number: string) =>
  (await query<{ id: string }>(`select id from requisitions where number = $1`, [number]))[0]!.id;
const openingId = async () =>
  (
    await query<{ id: string }>(
      `select id from job_openings where slug = 'quality-engineer-ahmedabad-demo'`,
    )
  )[0]!.id;

for (const theme of THEMES) {
  test.describe(`staff screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    test('requisitions list, awaiting view and the new-requisition seat step', async ({ page }) => {
      await page.goto('/staff/hiring/requisitions');
      await expect(
        page.getByText('Quality Engineer').locator('visible=true').first(),
      ).toBeVisible();
      await check(page, 'requisitions', theme);

      await page.goto('/staff/hiring/requisitions/new');
      await expect(page.getByRole('heading', { name: 'Which seat is this for?' })).toBeVisible();
      await check(page, 'requisition-new-seat', theme);
      // The open Combobox of vacant seats.
      await page.getByRole('combobox', { name: 'Seat' }).click();
      await expect(page.getByRole('option').first()).toBeVisible();
      await axe(page, `seat combobox open ${theme}`);
      await page.keyboard.press('Escape');
      await page.getByRole('radio', { name: /A new seat/ }).click();
      await expect(page.getByLabel('Job title')).toBeVisible();
      await check(page, 'requisition-new-seat-proposed', theme);
    });

    test('requisition record and its menu', async ({ page }) => {
      await page.goto(`/staff/hiring/requisitions/${await requisitionId('REQ/DEMO/0001')}`);
      await expect(page.getByTestId('requisition-state')).toHaveText('Approved');
      await check(page, 'requisition-record', theme);
      await page.getByRole('tab', { name: 'Seat' }).click();
      await check(page, 'requisition-record-seat', theme);
      await page.getByRole('button', { name: 'More actions' }).click();
      await expect(page.getByRole('menuitem', { name: 'Put on hold' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menuitem', { name: 'Put on hold' })).toHaveCount(0);
    });

    test('the requisition wizard steps on a draft', async ({ page }) => {
      const [draft] = await query<{ id: string }>(
        `select id from requisitions where number = 'REQ/DHE/E2E/0001'`,
      );
      const id = draft!.id;
      await page.goto(`/staff/hiring/requisitions/${id}/edit`);
      for (const step of ['Reason', 'Budget and timing', 'People', 'Why this hire', 'Review']) {
        try {
          await expect(page.getByRole('heading', { name: step, exact: true })).toBeVisible();
        } catch (error) {
          const seen = await page.locator('main, [role="region"], [role="alert"]').allInnerTexts();
          throw new Error(
            `wizard step ${step} did not appear. Page text: ${seen.join(' | ').slice(0, 700)}`,
            {
              cause: error,
            },
          );
        }
        await ready(page);
        await axe(page, `wizard ${step} ${theme}`);
        if (step === 'Budget and timing') {
          // The money field swaps its formatted text for the plain digits when it gets focus (and selects
          // them a frame later). Typing in the same instant can land in the text that is being swapped
          // out, and the value then comes out doubled, so the test lets the field settle first.
          const highest = page.getByLabel(/Highest per year/);
          await highest.focus();
          await expect(highest).toHaveValue('900000');
          await highest.fill('900000');
          await expect(highest).toHaveValue('900000');
        }
        if (step === 'Why this hire') {
          await page
            .getByLabel(/Justification/)
            .fill('A design engineer is needed for the new plants this year.');
        }
        if (step !== 'Review') await page.getByRole('button', { name: 'Continue' }).click();
      }
      // Review with an error state: going back to a step and clearing a required field.
      await page.getByRole('button', { name: 'Back' }).click();
      await page.getByLabel(/Justification/).fill('short');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText('Write at least a sentence.')).toBeVisible();
      await axe(page, `wizard error ${theme}`);
    });

    test('openings list, new-opening dialog, opening record tabs', async ({ page }) => {
      await page.goto('/staff/hiring/openings');
      await expect(
        page.getByText('Quality Engineer').locator('visible=true').first(),
      ).toBeVisible();
      await check(page, 'openings', theme);
      await page.getByRole('button', { name: 'New opening' }).click();
      await expect(page.getByRole('dialog', { name: 'New opening' })).toBeVisible();
      await axe(page, `new opening dialog ${theme}`);
      await page.keyboard.press('Escape');

      await page.goto(`/staff/hiring/openings/${await openingId()}`);
      await expect(page.getByTestId('opening-status')).toHaveText('Published');
      await expectPickedDate(page);
      await check(page, 'opening-content', theme);
      for (const [tab, name] of [
        ['Preview', 'opening-preview'],
        ['Links', 'opening-links'],
        ['Applications', 'opening-applications'],
      ] as const) {
        await page.getByRole('tab', { name: tab }).click();
        await check(page, name, theme);
      }
      await page.getByRole('button', { name: 'Add an application' }).click();
      const sheet = page.getByRole('dialog', { name: 'Add an application' });
      await expect(sheet).toBeVisible();
      await axe(page, `entry sheet ${theme}`);
      await page.keyboard.press('Escape');
    });

    test('job descriptions and sources', async ({ page }) => {
      await page.goto('/staff/hiring/job-descriptions');
      await expect(page.getByText('Site Engineer').locator('visible=true').first()).toBeVisible();
      await check(page, 'job-descriptions', theme);
      await page
        .getByText('Design Engineer', { exact: true })
        .locator('visible=true')
        .first()
        .click();
      const sheet = page.getByRole('dialog', { name: 'Design Engineer' });
      await expect(sheet).toBeVisible();
      await axe(page, `jd sheet ${theme}`);
      await closeWithEscape(page, sheet);

      await page.goto('/staff/hiring/sources');
      await expect(
        page.getByText('Demo Talent Partners (invented)').locator('visible=true').first(),
      ).toBeVisible();
      await check(page, 'sources-agencies', theme);
      for (const [tab, name] of [
        ['Source types', 'sources-types'],
        ['Referrals', 'sources-referrals'],
      ] as const) {
        await page.getByRole('tab', { name: tab }).click();
        await check(page, name, theme);
      }
      await page.getByRole('tab', { name: 'Agencies' }).click();
      await page.getByRole('button', { name: 'New agency' }).click();
      await expect(page.getByRole('dialog', { name: 'New agency' })).toBeVisible();
      await axe(page, `agency sheet ${theme}`);
    });
  });

  test.describe(`career pages (${theme})`, () => {
    test('list, job page, hover, my applications and the application steps', async ({
      browser,
      baseURL,
    }, info) => {
      test.setTimeout(180_000);
      // A fixed number per project and theme, so parallel tests never share a code and baselines are stable.
      const phone = `90000990${info.project.name === 'hiring' ? 1 : 2}${theme === 'light' ? 1 : 2}`;
      const viewport = info.project.use.viewport!;
      const context = await browser.newContext({
        baseURL: baseURL!,
        viewport,
        reducedMotion: 'reduce',
        deviceScaleFactor: info.project.name === 'hiring' ? 1 : 2,
        hasTouch: info.project.name !== 'hiring',
        extraHTTPHeaders: {
          'x-forwarded-for': `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${(randomBytes(1)[0]! % 250) + 1}`,
        },
      });
      const page = await context.newPage();
      await setTheme(page, theme);

      await page.goto('/careers');
      await expect(page.getByRole('heading', { name: 'Quality Engineer' })).toBeVisible();
      await check(page, 'careers-list', theme);
      // Hover state of a job card.
      await page
        .getByRole('link', { name: /Quality Engineer/ })
        .first()
        .hover();
      await axe(page, `careers card hover ${theme}`);
      // Filters: a search that matches nothing.
      await page
        .getByRole('searchbox')
        .or(page.getByPlaceholder('Search roles'))
        .first()
        .fill('zzzz');
      await expect(page.getByRole('heading', { name: 'Nothing matches that' })).toBeVisible();
      await check(page, 'careers-list-empty', theme);

      await page.goto(DEMO_OPENING);
      await expect(page.getByRole('heading', { level: 1, name: 'Quality Engineer' })).toBeVisible();
      await check(page, 'careers-job', theme);

      await page.goto('/careers/no-such-role');
      await expect(
        page.getByRole('heading', { name: 'We could not find that page' }),
      ).toBeVisible();
      await check(page, 'careers-missing', theme);

      // Signed in as a candidate: my applications (empty), then the application steps.
      await clearPhoneRateLimit(`+91${phone}`);
      await signInCandidate(context, baseURL!, phone, { fixedPhone: true });
      await page.goto('/candidate/applications');
      await expect(page.getByRole('heading', { name: 'You have not applied yet' })).toBeVisible();
      await check(page, 'candidate-applications-empty', theme);

      await page.goto(`${DEMO_OPENING}/apply`);
      await expect(page.getByRole('heading', { name: 'Your details' })).toBeVisible();
      await page.getByLabel('Full name').fill('Chitra Demo-Applicant');
      await check(page, 'apply-details', theme);
      await page.getByLabel('Full name').fill('');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByText('Enter your full name.')).toBeVisible();
      await axe(page, `apply details error ${theme}`);
      await page.getByLabel('Full name').fill('Chitra Demo-Applicant');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { name: 'Your experience' })).toBeVisible();
      await page.getByRole('radio', { name: 'Yes' }).click();
      await check(page, 'apply-experience', theme);
      await page.getByLabel('Total experience (years)').fill('6');
      await page.getByLabel('Where do you live now?').fill('Pune');
      await page.getByLabel('Notice period (days)').fill('30');
      await page.getByLabel('How many years in solar EPC?').fill('2');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { name: 'Your resume' })).toBeVisible();
      await check(page, 'apply-resume', theme);
      // A wrong file type is refused with a clear message.
      await page.locator('input[type="file"]').setInputFiles({
        name: 'picture.png',
        mimeType: 'image/png',
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      });
      await expect(
        page.getByText('That file type is not allowed.').locator('visible=true').first(),
      ).toBeVisible();
      await axe(page, `apply resume error ${theme}`);
      await context.close();
    });
  });
}
