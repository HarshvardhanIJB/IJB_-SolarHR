import { readFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { expect, expectNoAxeViolations, setTheme, test, type Page } from '../auth/fixtures';
import { ASHA_STATE, IDS_FILE, MAKER_STATE, NOW, VIEWER_STATE } from './env';
import { expectNoRawKeys, open, session } from './helpers';
import {
  closeOutputsDb,
  drawSlipInCompanyLayout,
  entityName,
  pinClocks,
  redrawSlip,
  removeCompanyLayout,
  slipId,
  type OutputsIds,
  type OutputsLogins,
} from './support';

/*
 * The layout screen: payroll sets out a payslip of the company's own, sees it drawn on invented
 * people, sends it for approval, and the HR administrator sees the same preview and turns it down,
 * so no layout is left in force for the other checks. The same screen at 360 px only reads. An
 * employee then opens a payslip drawn in an approved layout, what is typed on the screen is followed
 * to the paper, and the screen is driven by keyboard and read in the dark theme. Every layout
 * approved here is put back.
 */

const SCREEN = '/staff/payroll/settings/documents';

const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);

const paper = (page: Page) => page.frameLocator('[data-testid="preview"] iframe').locator('body');
const storedIds = () =>
  JSON.parse(readFileSync(IDS_FILE, 'utf8')) as OutputsIds & { logins: OutputsLogins };

/**
 * The accessibility scan, the preview included. The preview runs nothing (`sandbox=""`), so the
 * scanner's own pass inside it never answers and the test hangs. For the scan only, the same page is
 * loaded again with scripts allowed: every node is still checked by every rule.
 */
async function scan(page: Page, name: string) {
  await page.locator('[data-testid="preview"] iframe').evaluate(
    (frame: HTMLIFrameElement) =>
      new Promise<void>((loaded) => {
        frame.addEventListener('load', () => loaded(), { once: true });
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.setAttribute('srcdoc', frame.srcdoc);
      }),
  );
  await expectNoAxeViolations(page, name);
}

/** Tab, and nothing else, until the control has the focus. */
async function tabOnto(page: Page, control: Locator) {
  await expect(control).toBeVisible();
  for (let i = 0; i < 200; i += 1) {
    if (await control.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Tab did not reach the control');
}

/** How many times Tab is pressed to get from where the focus is to the control. */
async function stopsTo(page: Page, control: Locator, limit = 25) {
  for (let pressed = 1; pressed <= limit; pressed += 1) {
    await page.keyboard.press('Tab');
    if (await control.evaluate((el) => el === document.activeElement)) return pressed;
  }
  throw new Error(`Not reached within ${limit} stops`);
}

/**
 * Every row of a list, by keyboard alone: arrows move between rows, Enter goes into a row's
 * controls, Escape comes back; and one Tab leaves the whole list.
 */
async function everyRow(page: Page, testId: string) {
  const list = page.getByTestId(testId);
  const rows = list.locator('[data-row-header]');
  const total = await rows.count();
  expect(total, `${testId}: rows`).toBeGreaterThan(0);
  await rows.first().focus();
  for (let i = 0; i < total; i += 1) {
    await expect(rows.nth(i)).toBeFocused();
    await page.keyboard.press('Enter');
    const inside = () =>
      list.evaluate((el) =>
        Boolean(
          document.activeElement?.closest('[data-row-panel]') &&
          el.contains(document.activeElement),
        ),
      );
    await expect
      .poll(inside, { message: `${testId}: row ${i + 1} opens into its controls` })
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(rows.nth(i)).toBeFocused();
    await page.keyboard.press('ArrowDown');
  }
  await page.keyboard.press('Tab');
  // The list itself (the rows), not the button that adds to it.
  const stillInRows = () =>
    list.evaluate((el) =>
      (el.tagName === 'OL' ? el : el.querySelector('ol')!).contains(document.activeElement),
    );
  await expect.poll(stillInRows, { message: `${testId}: one Tab leaves the list` }).toBe(false);
}

/** Whether the focus is inside the element. */
const holdsFocus = (area: Locator) => area.evaluate((el) => el.contains(document.activeElement));

/**
 * Inside a row, by Tab: its controls are reached one after another, the last Tab leaves the row, and
 * moving it keeps it open with the focus on the button just pressed.
 */
async function withinARow(page: Page, testId: string) {
  const list = page.getByTestId(testId);
  const headers = list.locator('[data-row-header]');
  const panel = list.locator('[data-row-panel]');
  await headers.first().focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => holdsFocus(panel)).toBe(true);
  const reached: string[] = [];
  while (reached.length < 80 && (await holdsFocus(panel))) {
    reached.push(
      await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? 'field'),
    );
    await page.keyboard.press('Tab');
  }
  expect(await holdsFocus(panel), `${testId}: Tab leaves the row`).toBe(false);
  expect(reached.length, `${testId}: controls reached`).toBeGreaterThan(3);
  expect(reached.join('|')).toMatch(/Remove /);

  // Down twice on one button, then back up on the other: the row is never opened again.
  await panel.locator('[data-entry="down"]').focus();
  for (const row of [1, 2]) {
    await page.keyboard.press('Enter');
    await expect(headers.nth(row)).toHaveAttribute('aria-expanded', 'true');
    await expect(panel.locator('[data-entry="down"]')).toBeFocused();
  }
  await panel.locator('[data-entry="up"]').focus();
  for (const row of [1, 0]) {
    await page.keyboard.press('Enter');
    await expect(headers.nth(row)).toHaveAttribute('aria-expanded', 'true');
    await expect.poll(() => holdsFocus(panel), { message: `${testId}: focus after up` }).toBe(true);
  }
  await headers.first().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(panel).toHaveCount(0);
}

/** A new row takes the focus; removing every row ends on the button that adds one. */
async function addAndRemove(page: Page, testId: string, addName: string) {
  const list = page.getByTestId(testId);
  const headers = list.locator('[data-row-header]');
  const panel = list.locator('[data-row-panel]');
  const before = await headers.count();
  const add = page.getByRole('button', { name: addName, exact: true });
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(headers).toHaveCount(before + 1);
  await expect(headers.last()).toHaveAttribute('aria-expanded', 'true');
  await expect.poll(() => holdsFocus(panel), { message: `${testId}: the new row` }).toBe(true);
  for (let left = before + 1; left > 0; left -= 1) {
    if ((await panel.count()) === 0) {
      await headers.nth(left - 1).focus();
      await page.keyboard.press('Enter');
    }
    await panel
      .getByRole('button', { name: /^Remove / })
      .first()
      .focus();
    await page.keyboard.press('Enter');
    await expect(headers).toHaveCount(left - 1);
  }
  await expect(add).toBeFocused();
}

test('a company’s own payslip is set out and previewed', async ({ browser, baseURL, viewport }) => {
  const phone = (viewport?.width ?? 1440) < 500;
  const maker = await session(browser, baseURL!, MAKER_STATE, viewport!);
  const { page } = maker;
  await open(page, SCREEN);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('layouts');
  await page.getByRole('radio', { name: 'Our own' }).click();
  await expect(page.getByTestId('header-rows')).toBeVisible();
  await expect(page.getByTestId('earning-rows').getByTestId('row').first()).toBeVisible();
  // Earned leave accrues and the starting strip has no column for what was credited.
  await expect(page.getByTestId('leave-unadded')).toContainText('will not add up across');
  await noSideScroll(page);
  await expectNoRawKeys(page, 'layout screen');
  await expectNoAxeViolations(page, 'layout screen');

  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(paper(page)).toContainText('Staff details');
  await expect(paper(page)).toContainText('SALARY SLIP');
  await expect(paper(page)).toContainText('In hand (A less B)');
  await noSideScroll(page);

  for (const [document, words] of [
    ['Register', 'Pay sheet for'],
    ['Settlement', 'SETTLEMENT ON LEAVING'],
  ] as const) {
    await page.getByRole('radio', { name: document }).click();
    await page.getByRole('radio', { name: 'Our own' }).click();
    await page.getByRole('button', { name: 'Show preview' }).click();
    await expect(paper(page)).toContainText(words);
    await noSideScroll(page);
  }

  if (phone) return maker.context.close();

  await page.getByRole('radio', { name: 'Payslip' }).click();
  await page.getByRole('radio', { name: 'Our own' }).click();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  const waiting = page.getByTestId('waiting-layout');
  await expect(waiting).toHaveCount(1);
  // The maker is told why they cannot approve it.
  await expect(waiting).toContainText('A second person has to approve it');

  const approver = await session(browser, baseURL!, VIEWER_STATE);
  await open(approver.page, SCREEN);
  const theirs = approver.page.getByTestId('waiting-layout');
  await theirs.getByRole('button', { name: 'Preview the proposed layout' }).click();
  await expect(paper(approver.page)).toContainText('Staff details');
  await theirs.getByRole('button', { name: 'Reject' }).click();
  const dialog = approver.page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('Keep the standard payslip for now.');
  await dialog.getByRole('button', { name: /reject/i }).click();
  await expect(approver.page.getByTestId('waiting-layout')).toHaveCount(0);
  await expect(approver.page.getByTestId('history')).toContainText('Rejected');
  await expect(approver.page.getByText('The standard layout is in force today.')).toBeVisible();
  await approver.context.close();
  await maker.context.close();
});

test('an employee sees the company’s payslip on screen, and Print prints that page', async ({
  browser,
  baseURL,
  viewport,
}) => {
  const ids = storedIds();
  const slip = await slipId(ids.runs.aug, ids.persons.asha);
  pinClocks(new Date(NOW));
  try {
    await drawSlipInCompanyLayout(ids.logins, ids.entityId, slip);
    const asha = await session(browser, baseURL!, ASHA_STATE, viewport!);
    const { page } = asha;
    await open(page, `/staff/me/payslips/${slip}`);
    const shown = page.frameLocator('[data-testid="payslip-paper"] iframe').locator('body');
    await expect(shown).toContainText('Staff details');
    await expect(shown).toContainText('In hand (A less B)');
    await expect(page.getByTestId('payslip-sheet')).toHaveCount(0);
    // Set in the PDF's own typeface, carried in the page: it breaks its lines as the file does.
    await expect(page.locator('[data-testid="payslip-paper"] iframe')).toHaveAttribute(
      'srcdoc',
      /@font-face/,
    );
    await noSideScroll(page);

    // Which window is asked to print, and what it holds.
    await page.evaluate(() => {
      const frame = document.querySelector<HTMLIFrameElement>(
        '[data-testid="payslip-paper"] iframe',
      )!.contentWindow!;
      const note = (what: string) => (document.body.dataset.printed = what);
      frame.print = () => note(frame.document.body.innerText);
      window.print = () => note('the app around the slip');
    });
    await page.getByRole('button', { name: 'Print', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-printed', /staff details/i);
    await asha.context.close();
  } finally {
    await removeCompanyLayout(ids.logins, ids.entityId, slip);
    pinClocks(null);
    await closeOutputsDb();
  }
});

test('what is typed on the screen is what each document draws', async ({
  browser,
  baseURL,
  viewport,
}) => {
  test.skip((viewport?.width ?? 1440) < 500, 'typed once, at the desk');
  const ids = storedIds();
  const slip = await slipId(ids.runs.aug, ids.persons.asha);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const { page } = maker;
  await open(page, SCREEN);
  const type = (label: string, words: string) =>
    page.getByLabel(label, { exact: true }).fill(words);
  const preview = async (...words: string[]) => {
    await page.getByRole('button', { name: 'Show preview' }).click();
    for (const word of words) await expect(paper(page)).toContainText(word);
  };

  await page.getByRole('radio', { name: 'Register' }).click();
  await page.getByRole('radio', { name: 'Our own' }).click();
  await type('Register heading', 'Typed pay sheet');
  await type('Name of the totals row', 'Typed everybody');
  await preview('Typed pay sheet', 'Typed everybody');

  await page.getByRole('radio', { name: 'Settlement' }).click();
  await page.getByRole('radio', { name: 'Our own' }).click();
  await type('Statement heading', 'TYPED PARTING SHEET');
  await type('Signature 1', 'Typed by the maker');
  await preview('TYPED PARTING SHEET', 'Typed by the maker');

  // The payslip goes the whole way: sent for this entity, approved, and on the employee's screen.
  await page.getByRole('radio', { name: 'Payslip' }).click();
  await page.getByRole('combobox', { name: 'Legal entity' }).click();
  await page.getByRole('option', { name: await entityName(ids.entityId), exact: true }).click();
  await page.getByRole('radio', { name: 'Our own' }).click();
  await type('Payslip heading', 'TYPED PAY ADVICE');
  await type('Heading of the details box', 'Typed about you');
  await preview('TYPED PAY ADVICE', 'Typed about you');
  await page.getByLabel('Applies from').focus();
  await page.keyboard.type('01/08/2026');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-date-value="2026-08-01"]')).toBeVisible();
  await page.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByTestId('waiting-layout')).toHaveCount(1);

  pinClocks(new Date(NOW));
  try {
    const approver = await session(browser, baseURL!, VIEWER_STATE);
    await open(approver.page, SCREEN);
    await approver.page
      .getByTestId('waiting-layout')
      .getByRole('button', { name: 'Approve' })
      .click();
    await expect(approver.page.getByTestId('waiting-layout')).toHaveCount(0);
    await approver.context.close();

    await redrawSlip(ids.logins, slip);
    const asha = await session(browser, baseURL!, ASHA_STATE);
    await open(asha.page, `/staff/me/payslips/${slip}`);
    const shown = asha.page.frameLocator('[data-testid="payslip-paper"] iframe').locator('body');
    await expect(shown).toContainText('TYPED PAY ADVICE');
    await expect(shown).toContainText('Typed about you');
    await asha.context.close();
  } finally {
    await removeCompanyLayout(ids.logins, ids.entityId, slip);
    pinClocks(null);
    await closeOutputsDb();
  }
  await maker.context.close();
});

test('the screen works from the keyboard', async ({ browser, baseURL, viewport }) => {
  test.skip((viewport?.width ?? 1440) < 500, 'a keyboard goes with the desk');
  // Some seventy rows are opened and closed in turn, and a few worked through.
  test.setTimeout(180_000);
  const maker = await session(browser, baseURL!, MAKER_STATE);
  const { page } = maker;
  await open(page, SCREEN);
  const radio = (name: string) => page.getByRole('radio', { name, exact: true });
  await tabOnto(page, radio('Payslip'));
  await page.keyboard.press('ArrowRight');
  await expect(radio('Register')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(radio('Register')).toBeChecked();
  await tabOnto(page, radio('Standard'));
  await page.keyboard.press('ArrowRight');
  await expect(radio('Our own')).toBeFocused();
  await page.keyboard.press('Space');
  await expect(radio('Our own')).toBeChecked();
  const heading = page.getByLabel('Register heading', { exact: true });
  await tabOnto(page, heading);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Keyed pay sheet');
  // Preview and send sit between the heading fields and the lists: a few stops, not hundreds.
  const show = page.getByRole('button', { name: 'Show preview' });
  const stops: Record<string, number> = { register: await stopsTo(page, show) };
  await page.keyboard.press('Enter');
  await expect(paper(page)).toContainText('Keyed pay sheet');
  await everyRow(page, 'columns');
  await everyRow(page, 'summary');
  await withinARow(page, 'columns');

  for (const [document, headingLabel, lists] of [
    [
      'Payslip',
      'Payslip heading',
      ['header-rows', 'earning-rows', 'deduction-rows', 'leave-columns'],
    ],
    ['Settlement', 'Statement heading', ['header-rows', 'earning-rows', 'deduction-rows']],
  ] as const) {
    await page.getByRole('radio', { name: document, exact: true }).click();
    await page.getByRole('radio', { name: 'Our own', exact: true }).click();
    await page.getByLabel(headingLabel, { exact: true }).focus();
    stops[document.toLowerCase()] = await stopsTo(page, show);
    for (const list of lists) await everyRow(page, list);
    if (document === 'Payslip') await addAndRemove(page, 'leave-columns', 'Add a column');
  }
  // Written as a GitHub notice, so the counts can be read from the run without its log.
  console.log(`::notice title=Tab stops to Show preview::${JSON.stringify(stops)}`);
  await maker.context.close();
});

test('the screen and its preview in the dark theme', async ({ browser, baseURL, viewport }) => {
  const maker = await session(browser, baseURL!, MAKER_STATE, viewport!);
  const { page } = maker;
  await setTheme(page, 'dark');
  await open(page, SCREEN);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: 'Our own' }).click();
  await expect(page.getByTestId('header-rows')).toBeVisible();
  await page.getByRole('button', { name: 'Show preview' }).click();
  await expect(paper(page)).toContainText('Staff details');
  // The paper stays white in a dark app: it is what prints.
  await expect(page.frameLocator('[data-testid="preview"] iframe').locator('html')).toHaveCSS(
    'background-color',
    'rgb(255, 255, 255)',
  );
  await noSideScroll(page);
  // What only the real frame can fail on: it has a name, and the keyboard gets past it.
  const frame = page.locator('[data-testid="preview"] iframe');
  await expect(frame).toHaveAttribute('title', /\S/);
  await page.getByRole('button', { name: 'Show preview' }).focus();
  let past = false;
  for (let i = 0; i < 12 && !past; i += 1) {
    await page.keyboard.press('Tab');
    past = await frame.evaluate((el) => {
      const at = document.activeElement;
      return (
        at !== null &&
        at !== el &&
        at !== document.body &&
        Boolean(el.compareDocumentPosition(at) & Node.DOCUMENT_POSITION_FOLLOWING)
      );
    });
  }
  expect(past, 'focus gets past the preview').toBe(true);
  await scan(page, 'layout screen and preview, dark');
  await maker.context.close();
});

test('the logo of a legal entity has its own tab', async ({ browser, baseURL, viewport }) => {
  const hr = await session(browser, baseURL!, VIEWER_STATE, viewport!);
  await open(hr.page, '/staff/settings/company');
  // A table row at 1440 px, a card at 360: the entity's name opens it in both.
  await hr.page
    .getByText('Demo Helios Engineering Private Limited')
    .filter({ visible: true })
    .first()
    .click();
  await hr.page.getByRole('tab', { name: 'Logo and letterhead' }).click();
  await expect(hr.page.getByTestId('branding-logo')).toBeVisible();
  await expect(hr.page.getByTestId('branding-letterhead')).toBeVisible();
  await noSideScroll(hr.page);
  await expectNoRawKeys(hr.page, 'logo tab');
  await expectNoAxeViolations(hr.page, 'logo tab');
  await hr.context.close();
});
