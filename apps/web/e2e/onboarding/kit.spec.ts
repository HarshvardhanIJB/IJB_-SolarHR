import { randomBytes } from 'node:crypto';
import type { Browser, Page } from '@playwright/test';
import {
  demoKitFile,
  saveKitForm,
  saveMyKitAnswers,
  saveMySection,
  submitMyItem,
} from '@solarhr/module-onboarding';
import { expect, expectNoAxeViolations, hydrated, setTheme, settle, test } from '../auth/fixtures';
import { CANDIDATES, ONB_APPROVER_STATE, ONB_HR_STATE, onbCandidateState, PEOPLE } from './env';
import { actorById, as, closeOnboardingDb, database_, makeForms, query, readEnv } from './support';

/*
 * The company's own joining forms: HR imports the invented demo kit and changes a form on the
 * designer (1440 px), a joiner answers and signs on a phone (360 px), and HR's view of that kit
 * signs its part and marks the form checked. The kit, and everything answered or signed on it, is
 * removed before the first step and after the last, so an attempt never meets an earlier one's work.
 */

const JOINER = 'other';
/** A form that needs only what the joiner's steps already hold, signed by the joiner and a witness. */
const UNDERTAKING = 'SUN-F11';

const own = () => {
  const [a, b, c] = randomBytes(3);
  return { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` };
};

/**
 * Answers and signing states are held by case and form code, not by the kit's rows, so removing the
 * forms alone would leave a retried joiner with their answers saved and their forms signed.
 */
async function removeKit() {
  for (const table of ['renders', 'states', 'answers', 'reveals', 'forms'])
    await query(`delete from onboarding_kit_${table}`);
  await query(`delete from onboarding_kits`);
}

async function session(
  browser: Browser,
  baseURL: string,
  state: string,
  phone: boolean,
  theme: 'light' | 'dark' = 'light',
) {
  const context = await browser.newContext({
    baseURL,
    storageState: state,
    viewport: phone ? { width: 360, height: 780 } : { width: 1440, height: 900 },
    deviceScaleFactor: phone ? 2 : 1,
    hasTouch: phone,
    reducedMotion: 'reduce',
    extraHTTPHeaders: own(),
  });
  const page = await context.newPage();
  await setTheme(page, theme);
  const goto = page.goto.bind(page);
  page.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(page);
    return response;
  };
  return { context, page };
}

/**
 * The accessibility scan, print previews included. A preview runs nothing (`sandbox=""`), so the
 * scanner's own pass inside it never answers and the test hangs. For the scan only, the same page is
 * loaded again with scripts allowed: every node is still checked by every rule.
 */
async function scan(page: Page, name: string) {
  for (const preview of await page.getByTestId('kit-preview').all())
    await preview.evaluate(
      (frame: HTMLIFrameElement) =>
        new Promise<void>((loaded) => {
          frame.addEventListener('load', () => loaded(), { once: true });
          frame.setAttribute('sandbox', 'allow-scripts');
          frame.setAttribute('srcdoc', frame.srcdoc);
        }),
    );
  await expectNoAxeViolations(page, name);
}

const fitsTheWidth = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

async function joinerActor() {
  const [row] = await query<{ id: string }>(`select id from users where phone_number = $1`, [
    `+91${CANDIDATES[JOINER]!.phone}`,
  ]);
  return actorById(row!.id);
}

/**
 * The demo kit, with no form standing for a statutory section and no number printed in full: other
 * projects share this database, and an approval request would stay in their inboxes.
 */
function kitFile() {
  const file = demoKitFile();
  for (const form of file.forms) {
    delete form.standsFor;
    for (const block of form.blocks) {
      if (block.kind === 'fields') for (const field of block.fields) delete field.full;
      if (block.kind === 'table') for (const column of block.columns) delete column.full;
    }
  }
  return file;
}

/** A form stated to fill one page that cannot: more lines than the smallest setting holds. */
const LINES = Array.from({ length: 90 }, () => 'A line of wording.').join('\n');
const LONG_FORM = {
  code: 'SUN-F16',
  title: 'A long notice',
  applicability: 'Everyone',
  layout: { pages: 1 },
  blocks: [{ kind: 'text' as const, text: LINES }],
};

/** One choice of a designer's list. */
async function choose(page: Page, field: string, option: string) {
  await page.getByRole('combobox', { name: field }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

async function sign(page: Page, slot: string) {
  const row = page.getByTestId(`slot-${slot}`);
  await page.getByTestId(`prepare-${slot}`).click();
  // The page is queued for the worker; in the tests the worker's pass is run here.
  await expect(row).toHaveAttribute('data-state', /preparing|ready/);
  await makeForms();
  await expect(row).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  const box = page.getByTestId(`sign-${slot}`);
  await box.getByTestId('typed-name').fill('Demo Signer');
  await box.getByTestId('sign-agree').click();
  await box.getByTestId('sign-submit').click();
  await expect(row).toHaveAttribute('data-state', 'signed', { timeout: 30_000 });
}

test.describe("a company's own joining forms", () => {
  test.describe.configure({ mode: 'serial' });
  test.setTimeout(600_000);

  test.beforeAll(async () => {
    await removeKit();
    const db = (await database_()).db;
    const actor = await joinerActor();
    await saveMySection(db, actor, 'address', {
      current: { line1: '7 Invented Lane', city: 'Pune', stateCode: 'MH', pincode: '411001' },
      sameAsCurrent: true,
    });
    await submitMyItem(db, actor, 'address');
  });

  test.afterAll(async () => {
    await removeKit();
    await closeOnboardingDb();
  });

  test('HR imports a kit and changes its forms on the designer', async ({ browser, baseURL }) => {
    const { context, page } = await session(browser, baseURL!, ONB_APPROVER_STATE, false);
    await page.goto('/staff/hiring/onboarding/settings');
    await page.getByTestId('company-forms-designer').click();
    await expect(page.getByTestId('kit-forms')).toBeVisible();
    await page.getByTestId('kit-import').setInputFiles({
      name: 'kit.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(kitFile())),
    });
    await expect(page.getByTestId('form-row-SUN-F14')).toBeVisible();
    await settle(page);
    await scan(page, 'designer light');

    await page.getByTestId('kit-add-form').click();
    await page.getByTestId('form-code').fill('SUN-F15');
    await page.getByTestId('form-title').fill('A notice of our own');
    await page.getByTestId('form-applicability').fill('Everyone');
    await page.getByTestId('block-0').getByRole('textbox').fill('Welcome, {{person.fullName}}.');
    await page.getByTestId('add-signatures').click();
    await page.getByTestId('block-1').getByLabel('Words above the box').fill('Read by');
    // A box for office staff can be one signed at exit.
    await choose(page, 'Who signs', 'IT');
    await expect(
      page.getByRole('checkbox', { name: 'Signed when the person leaves' }),
    ).toBeVisible();
    await choose(page, 'Who signs', 'The joiner');
    // The pages the form is meant to fill, at what setting, and a block that starts a new one.
    await choose(page, 'Pages it fills', '1 page');
    await choose(page, 'Type size', '9 pt');
    await choose(page, 'Row height', '5 mm');
    await page.getByTestId('add-text').click();
    await page.getByTestId('block-2').getByRole('textbox').fill(LINES);
    await page
      .getByTestId('block-2')
      .getByRole('checkbox', { name: 'Start on a new page' })
      .click();
    await settle(page);
    await scan(page, 'designer editor light');
    await page.getByTestId('kit-save-form').click();
    await expect(page.getByTestId('form-row-SUN-F15')).toBeVisible();
    // The worker counts its pages; the list then says it cannot fit, on a desk and on a phone.
    await makeForms();
    await page.reload();
    await hydrated(page);
    await expect(page.getByTestId('fit-SUN-F15')).toContainText('even at the smallest setting');
    await settle(page);
    await scan(page, 'designer fit warning');
    const narrow = await session(browser, baseURL!, ONB_APPROVER_STATE, true);
    await narrow.page.goto('/staff/hiring/onboarding/forms');
    await expect(narrow.page.getByTestId('fit-SUN-F15')).toContainText('meant for 1');
    expect(await fitsTheWidth(narrow.page), 'the designer scrolls sideways').toBe(true);
    await settle(narrow.page);
    await scan(narrow.page, 'designer fit warning phone');
    await narrow.page.getByTestId('edit-SUN-F15').click();
    await expect(narrow.page.getByRole('combobox', { name: 'Pages it fills' })).toBeVisible();
    await expect(narrow.page.getByRole('combobox', { name: 'Row height' })).toBeVisible();
    await expect(narrow.page.getByRole('checkbox', { name: 'Start on a new page' })).toBeVisible();
    expect(await fitsTheWidth(narrow.page), 'the form editor scrolls sideways').toBe(true);
    await settle(narrow.page);
    await scan(narrow.page, 'designer editor phone');
    await narrow.context.close();

    await page.getByRole('button', { name: 'Remove A notice of our own' }).click();
    await expect(page.getByTestId('form-row-SUN-F15')).toHaveCount(0);

    await page.getByTestId('kit-edit-cover').click();
    await expect(page.getByTestId('kit-footer')).toHaveValue('Demonstration kit. Confidential.');
    await context.close();

    const dark = await session(browser, baseURL!, ONB_APPROVER_STATE, false, 'dark');
    await dark.page.goto('/staff/hiring/onboarding/forms');
    await expect(dark.page.getByTestId('form-row-SUN-F01')).toBeVisible();
    await settle(dark.page);
    await scan(dark.page, 'designer dark');
    await dark.context.close();
  });

  test('a joiner answers, signs and prints on a phone', async ({ browser, baseURL }) => {
    const state = onbCandidateState(JOINER);
    const { context, page } = await session(browser, baseURL!, state, true);
    await page.goto('/candidate/onboarding');
    await page.getByTestId('kit-link').getByRole('link').click();
    await expect(page.getByTestId('kit-candidate')).toBeVisible();
    expect(await fitsTheWidth(page), 'the forms page scrolls sideways').toBe(true);

    await page.getByTestId('answer-own.religion').fill('Prefer not to say');
    await page.getByTestId('kit-save').click();
    await expect(page.getByTestId('kit-save')).toBeDisabled();
    await page.reload();
    await hydrated(page);
    await expect(page.getByTestId('answer-own.religion')).toHaveValue('Prefer not to say');
    await saveMyKitAnswers((await database_()).db, await joinerActor(), {
      'own.hasNoFamily': 'no',
      'own.parentsNotDependent': 'both',
    });
    await settle(page);
    await scan(page, 'joiner forms light');

    const card = page.getByTestId(`kit-form-${UNDERTAKING}`);
    await page.getByTestId(`open-${UNDERTAKING}`).click();
    await expect(card.getByTestId('kit-preview')).toBeVisible();
    await sign(page, 'joiner');
    await expect(card).toHaveAttribute('data-status', 'waiting');
    expect(await fitsTheWidth(page), 'the open form scrolls sideways').toBe(true);

    await page.getByTestId('print-all').click();
    await expect(page.getByTestId('kit-file').last()).toBeVisible();
    await makeForms();
    await expect(page.getByTestId('kit-file').last()).toHaveAttribute('data-state', 'ready', {
      timeout: 30_000,
    });
    await context.close();

    const dark = await session(browser, baseURL!, state, true, 'dark');
    await dark.page.goto('/candidate/onboarding/forms');
    await expect(dark.page.getByTestId('kit-candidate')).toBeVisible();
    await settle(dark.page);
    await scan(dark.page, 'joiner forms dark');
    await dark.context.close();
  });

  test('HR sees where every form stands, a colleague witnesses, and HR marks it checked', async ({
    browser,
    baseURL,
  }) => {
    const caseId = readEnv().cases[JOINER]!;
    const { context, page } = await session(browser, baseURL!, ONB_HR_STATE, false);
    await page.goto(`/staff/hiring/onboarding/${caseId}`);
    await page.getByTestId('company-forms').click();
    await expect(page.getByTestId('kit-index').locator('tbody tr')).toHaveCount(14);
    await page.getByTestId('answer-own.hrContact').fill('Hana Demo-Onboard');
    await page.getByTestId('kit-hr-save').click();
    await expect(page.getByTestId('kit-hr-save')).toBeDisabled();

    await page.getByTestId(`index-${UNDERTAKING}`).getByRole('button').click();
    const panel = page.getByTestId(`desk-form-${UNDERTAKING}`);
    await expect(panel).toBeVisible();
    await panel.getByRole('combobox', { name: 'Witness who signs online' }).click();
    await page.getByRole('option', { name: PEOPLE.approver }).click();

    // The colleague sees only their own part, on their own screen, and signs it there.
    const colleague = await session(browser, baseURL!, ONB_APPROVER_STATE, false);
    await colleague.page.goto('/staff/joining-forms');
    await colleague.page.getByTestId(`part-${UNDERTAKING}-witness`).click();
    await expect(colleague.page.getByTestId('kit-part')).toBeVisible();
    await settle(colleague.page);
    await scan(colleague.page, 'signer’s part light');
    await sign(colleague.page, 'witness');
    await colleague.context.close();

    await page.reload();
    await hydrated(page);
    await page.getByTestId(`index-${UNDERTAKING}`).getByRole('button').click();
    await page.getByTestId(`verify-${UNDERTAKING}`).click();
    await expect(page.getByTestId(`index-${UNDERTAKING}`)).toContainText('Checked by HR');
    await settle(page);
    await scan(page, 'HR forms light');
    await context.close();

    const dark = await session(browser, baseURL!, ONB_HR_STATE, false, 'dark');
    await dark.page.goto(`/staff/hiring/onboarding/${caseId}/forms`);
    await expect(dark.page.getByTestId('kit-index')).toBeVisible();
    await settle(dark.page);
    await scan(dark.page, 'HR forms dark');
    await dark.context.close();

    // A form meant for one page that this joiner's print takes more for: HR is told, at both sizes.
    const [admin] = await query<{ id: string }>(`select id from users where name = $1`, [
      PEOPLE.approver,
    ]);
    await as(await actorById(admin!.id), (s) => saveKitForm(s, { form: LONG_FORM }));
    const desk = await session(browser, baseURL!, ONB_HR_STATE, false);
    await desk.page.goto(`/staff/hiring/onboarding/${caseId}/forms`);
    await desk.page.getByTestId(`index-${LONG_FORM.code}`).getByRole('button').click();
    await desk.page.getByTestId(`desk-print-${LONG_FORM.code}`).click();
    await expect
      .poll(async () => {
        const made = await query(`select 1 from onboarding_kit_renders where form_code = $1`, [
          LONG_FORM.code,
        ]);
        return made.length;
      })
      .toBeGreaterThan(0);
    await makeForms();
    await desk.context.close();
    for (const phone of [false, true]) {
      const told = await session(browser, baseURL!, ONB_HR_STATE, phone);
      await told.page.goto(`/staff/hiring/onboarding/${caseId}/forms`);
      await expect(told.page.getByTestId('kit-overruns')).toContainText(LONG_FORM.code);
      expect(await fitsTheWidth(told.page), 'HR’s forms page scrolls sideways').toBe(true);
      await settle(told.page);
      await scan(told.page, phone ? 'HR overrun warning phone' : 'HR overrun warning');
      await told.context.close();
    }
  });
});
