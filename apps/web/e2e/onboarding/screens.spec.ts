import type { Browser, Locator, Page } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test } from '../auth/fixtures';
import { ready } from '../hiring/session';
import { CANDIDATES, onbCandidateState } from './env';
import { readEnv } from './support';
import { DATE_TEXT, expectDayFirst, expectScreen } from '../shared/screen';

/*
 * Every onboarding screen: WCAG 2.2 AA (axe) with no violations and a visual baseline, in light and dark,
 * at 1440 px (project `onboarding`) and 360 px (project `onboarding-phone`). The candidate screens show the
 * data the setup made. Dates move with the day, so the baselines mask the dates only, narrowly, and the
 * meaningful text is asserted separately. Nothing here changes data. Every screen also asserts that no raw
 * translation or engine key is on the page.
 */

const THEMES = ['light', 'dark'] as const;
const DATE = /\b\d{1,2} [A-Z][a-z]{2,3} \d{4}\b/;

/** What changes from run to run: the dates (the days to joining stay the same). */
function volatile(page: Page): Locator[] {
  return [
    page.getByText(DATE),
    page.getByRole('button', { name: DATE }),
    page.locator('[data-date-value]'),
  ];
}

async function noRawKeys(page: Page) {
  // The page's text, hidden parts included, without the scripts and styles the framework puts in the body.
  const text = await page.evaluate(() => {
    const copy = document.body.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
    return copy.textContent ?? '';
  });
  expect(
    text.match(/\b(onboarding|people|payroll|documents|hiring)\.[a-z_]+(\.[a-z_]+)*\b/)?.[0] ?? '',
  ).toBe('');
  expect(text.match(/\berrors\.[a-z]+\./)?.[0] ?? '').toBe('');
}

async function check(page: Page, name: string, theme: string) {
  await ready(page);
  await noRawKeys(page);
  await expectNoAxeViolations(page, `${name} ${theme}`);
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  await page.setViewportSize({
    width: page.viewportSize()!.width,
    height: Math.min(Math.max(height, 600), 5000),
  });
  // A page scrolled to reach an item would show its fixed bars part-way down the picture.
  await page.evaluate(() => window.scrollTo(0, 0));
  await ready(page);
  await expectScreen(page, `${name}-${theme}.png`, {
    mask: volatile(page),
    fixedText: DATE_TEXT,
  });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    `${name} ${theme} scrolls sideways`,
  ).toBe(true);
}

async function asCandidate(
  browser: Browser,
  baseURL: string,
  viewport: { width: number; height: number },
  theme: string,
  key: string,
) {
  const context = await browser.newContext({
    baseURL,
    storageState: onbCandidateState(key),
    viewport,
    reducedMotion: 'reduce',
    deviceScaleFactor: viewport.width < 500 ? 2 : 1,
  });
  const page = await context.newPage();
  await setTheme(page, theme as 'light');
  return { context, page };
}

for (const theme of THEMES) {
  test.describe(`onboarding screens (${theme})`, () => {
    test.beforeEach(async ({ page }) => {
      await setTheme(page, theme);
    });

    // ── the candidate ─────────────────────────────────────────────────────────────────────────

    test('the candidate portal home leads to the joining formalities', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const { context, page } = await asCandidate(browser, baseURL!, viewport!, theme, 'screens');
      await page.goto('/candidate');
      await expect(page.getByTestId('onboarding-entry')).toBeVisible();
      await expect(page.getByTestId('onboarding-entry')).toContainText('Your joining formalities');
      await check(page, 'candidate-home', theme);
      await context.close();
    });

    test('the overview of the steps with progress', async ({ browser, baseURL, viewport }) => {
      const { context, page } = await asCandidate(browser, baseURL!, viewport!, theme, 'screens');
      await page.goto('/candidate/onboarding');
      await expect(page.getByTestId('onboarding-overview')).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Your joining formalities', level: 1 }),
      ).toBeVisible();
      await expect(page.getByTestId('days-left')).toHaveText('30 days to go');
      // The step with the document HR sent back says it needs attention.
      await expect(page.getByTestId('step-documents')).toHaveAttribute(
        'data-status',
        'needs_attention',
      );
      await expect(page.getByTestId('step-about')).toHaveAttribute('data-status', 'done');
      await check(page, 'overview', theme);
      await context.close();
    });

    for (const [step, heading] of [
      ['about', 'About you'],
      ['family', 'Your family'],
      ['identity', 'Identity and bank'],
      ['declarations', 'Declarations and consents'],
      ['tax', 'Tax'],
      ['insurance', 'Health insurance'],
      ['review', 'Review'],
    ] as const) {
      test(`the step "${step}"`, async ({ browser, baseURL, viewport }) => {
        const { context, page } = await asCandidate(browser, baseURL!, viewport!, theme, 'screens');
        await page.goto(`/candidate/onboarding?step=${step}`);
        await expect(page.getByTestId('step-title')).toHaveText(heading);
        await expect(page.getByTestId(`onboarding-step-${step}`)).toBeVisible();
        await check(page, `step-${step}`, theme);
        await context.close();
      });
    }

    test('the documents step shows the note HR left, a promised document and the original to be seen', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const { context, page } = await asCandidate(browser, baseURL!, viewport!, theme, 'screens');
      await page.goto('/candidate/onboarding?step=documents');
      const pan = page.getByTestId('doc-doc:pan_card');
      await expect(pan).toHaveAttribute('data-status', 'rejected');
      await expect(pan.getByTestId('return-reason')).toHaveText(
        'The photo of the card is blurred.',
      );
      await expect(page.getByTestId('doc-doc:address_proof')).toHaveAttribute(
        'data-status',
        'to_follow',
      );
      await expect(page.getByTestId('doc-doc:highest_qualification')).toContainText(
        'HR will ask to see the original',
      );
      // The documents that depend on whether this is a first job are there (the answer was no), the site one is not.
      await expect(page.getByTestId('doc-doc:relieving_letter')).toBeVisible();
      await expect(page.getByTestId('doc-doc:site_fitness')).toHaveCount(0);
      await check(page, 'step-documents', theme);
      await context.close();
    });

    test('the statutory forms: the ESI declaration appears only for a joiner it applies to', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const esi = await asCandidate(browser, baseURL!, viewport!, theme, 'esi');
      await esi.page.goto('/candidate/onboarding?step=statutory');
      await expect(esi.page.getByTestId('section-esi_declaration')).toBeVisible();
      await expect(esi.page.getByTestId('section-pf_declaration')).toBeVisible();
      // Nominees are picked from the family already entered; nobody is typed again.
      const nomination = esi.page.getByTestId('section-pf_nomination');
      await nomination.getByRole('combobox', { name: 'Choose from your family' }).click();
      await esi.page.getByRole('option', { name: /Ravi Demo-Contact/ }).click();
      await expect(nomination.getByTestId('nominee-from-family')).toContainText(
        'Ravi Demo-Contact',
      );
      await check(esi.page, 'step-statutory-esi', theme);
      await esi.context.close();
      const plain = await asCandidate(browser, baseURL!, viewport!, theme, 'screens');
      await plain.page.goto('/candidate/onboarding?step=statutory');
      await expect(plain.page.getByTestId('section-pf_declaration')).toBeVisible();
      await expect(plain.page.getByTestId('section-esi_declaration')).toHaveCount(0);
      await plain.context.close();
    });

    test('someone who is not signed in, or has no case, cannot open the joining formalities', async ({
      browser,
      baseURL,
      viewport,
    }) => {
      const context = await browser.newContext({ baseURL: baseURL!, viewport: viewport! });
      const page = await context.newPage();
      await page.goto('/candidate/onboarding');
      expect(page.url()).not.toContain('/candidate/onboarding');
      await context.close();
    });

    // ── HR ────────────────────────────────────────────────────────────────────────────────────

    test('the queue', async ({ page }) => {
      await page.goto('/staff/hiring/onboarding');
      await expect(page.getByRole('heading', { name: 'Onboarding', level: 1 })).toBeVisible();
      const main = page.getByRole('main');
      await expect(main).toContainText(CANDIDATES.screens!.name);
      await expect(main).toContainText(CANDIDATES.keyboard!.name);
      // In the whole suite other packages' accepted offers have cases too: the picture shows this package's joiners only.
      await page.getByPlaceholder('Search joiners').fill('Demo-Joiner');
      await expect(main).not.toContainText('Demo-Offer');
      await check(page, 'queue', theme);
    });

    test('the queue tabs: HR sees every case with something it can act on, the candidate tab those with work left', async ({
      page,
    }) => {
      await page.goto('/staff/hiring/onboarding');
      const main = page.getByRole('main');
      await page.getByPlaceholder('Search joiners').fill('Demo-Joiner');
      // These two have documents and steps sent for checking, and more still for the candidate to do.
      const mixed = [CANDIDATES.screens!.name, CANDIDATES.keyboard!.name];
      await page.getByRole('radio', { name: 'HR' }).click();
      for (const name of mixed) await expect(main).toContainText(name);
      await page.getByRole('radio', { name: 'The candidate' }).click();
      for (const name of mixed) await expect(main).toContainText(name);
      // "Waiting on" keeps saying one thing for them (the phone lists rows as cards: the column is a table's).
      if (!test.info().project.name.endsWith('phone'))
        await expect(
          main.getByRole('row', { name: new RegExp(CANDIDATES.screens!.name) }),
        ).toContainText('The candidate');
    });

    test('a case: the entered data beside the document, item by item', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.screens}`);
      await expect(page.getByTestId('item-list')).toBeVisible();
      await page.getByTestId('item-doc:highest_qualification').click();
      const panel = page.getByTestId('item-panel');
      await expect(panel).toHaveAttribute('data-key', 'doc:highest_qualification');
      await expect(panel.getByTestId('original-state')).toContainText(
        'The original has not been seen yet',
      );
      // Accepting waits for the original to be seen.
      await expect(panel.getByTestId('accept')).toBeDisabled();
      await expect(panel.getByTestId('document-pane')).toBeVisible();
      await check(page, 'case-document', theme);
    });

    test('an item of data, with who entered it', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.screens}`);
      await page.getByTestId('item-family').click();
      const panel = page.getByTestId('item-panel');
      await expect(panel).toHaveAttribute('data-key', 'family');
      await expect(panel).toContainText(`Entered by ${CANDIDATES.screens!.name}`);
      await expect(panel.getByTestId('accept')).toBeEnabled();
      await check(page, 'case-data', theme);
    });

    // The screen the package exists for: a document beside the data it proves (images, so the pictures show both).
    const imageLoaded = async (page: Page) => {
      const image = page.getByTestId('document-image');
      await expect(image).toBeVisible();
      await expect
        .poll(() =>
          image.evaluate(
            (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
          ),
        )
        .toBe(true);
    };

    test('a section beside its documents: the card and the numbers it proves', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.other}`);
      await page.getByTestId('item-identity').click();
      const panel = page.getByTestId('item-panel');
      await expect(panel).toHaveAttribute('data-key', 'identity');
      await imageLoaded(page);
      // The buttons say which document they open.
      await expect(panel.getByRole('button', { name: 'PAN card' })).toBeVisible();
      await expect(panel.getByRole('button', { name: 'Aadhaar card' })).toBeVisible();
      // The data beside it: the name on the record and the numbers, masked.
      await expect(panel.getByTestId('section-data')).toContainText(CANDIDATES.other!.name);
      await expect(panel.getByTestId('number-pan')).toContainText(/XXXXXX\w{4}/);
      await expect(panel.getByTestId('number-aadhaar')).toContainText(/XXXX XXXX \d{4}/);
      await check(page, 'case-section-beside-documents', theme);
    });

    test('a document beside the data it proves', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.other}`);
      await page.getByTestId('item-doc:pan_card').click();
      const panel = page.getByTestId('item-panel');
      await expect(panel).toHaveAttribute('data-key', 'doc:pan_card');
      await imageLoaded(page);
      await expect(panel).toContainText('The data this document proves');
      await expect(panel.getByTestId('section-data')).toContainText(CANDIDATES.other!.name);
      await expect(panel.getByTestId('number-pan')).toContainText(/XXXXXX\w{4}/);
      await expect(panel.getByRole('button', { name: 'PAN card' })).toBeVisible();
      await check(page, 'case-document-beside-data', theme);
    });

    test('identity numbers are decided through the approval and are masked', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.screens}`);
      await page.getByTestId('item-identity').click();
      const panel = page.getByTestId('item-panel');
      await expect(panel).toHaveAttribute('data-key', 'identity');
      await expect(panel.getByTestId('decision-why')).toBeVisible();
      await check(page, 'case-identity', theme);
    });

    test('the case with a note, the history and the actions', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.screens}`);
      await page.getByTestId('item-doc:pan_card').click();
      await expect(page.getByTestId('item-panel')).toContainText(
        'The photo of the card is blurred.',
      );
      await expect(page.getByTestId('fill-for-candidate')).toBeVisible();
      await check(page, 'case-returned', theme);
    });

    test('sending back asks for a reason, and the dialog is accessible', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.keyboard}`);
      await page.getByTestId('item-personal').click();
      await page.getByTestId('reject').click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('reject-reason')).toBeVisible();
      await expect(dialog.getByTestId('reject-confirm')).toBeDisabled();
      await ready(page);
      await expectNoAxeViolations(page, `reject dialog ${theme}`);
      await expectDayFirst(page, `reject-dialog-${theme}.png`);
      await expect(dialog).toHaveScreenshot(`reject-dialog-${theme}.png`);
    });

    test('fill in for the candidate', async ({ page }) => {
      const env = readEnv();
      await page.goto(`/staff/hiring/onboarding/${env.cases.assist}/assist`);
      await expect(page.getByTestId('assist-steps')).toBeVisible();
      await expect(page.getByText('You are filling this in for the candidate')).toBeVisible();
      await check(page, 'assist', theme);
    });

    test('the settings: numbers, checklist and the rest', async ({ page }) => {
      await page.goto('/staff/hiring/onboarding/settings');
      await expect(page.getByTestId('settings-numbers')).toBeVisible();
      await expect(page.getByTestId('settings-checklist')).toContainText('PAN card');
      await expect(page.getByTestId('settings-checklist')).toContainText(
        'Medical fitness certificate for work at a project site',
      );
      await check(page, 'settings', theme);
    });
  });
}
