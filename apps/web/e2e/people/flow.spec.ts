import { expect, hydrated, settle, test, type Page } from '../auth/fixtures';
import { closePeopleDb, personIdBySeat } from './db';
import { HR2_STATE, HR_STATE } from './env';

/*
 * The main flow of the employee records, in a real browser against the invented demo data: HR finds
 * an employee in the directory, completes the record across the tabs, enters a PAN and a bank
 * account (both wait for a second person), a second HR administrator approves them, HR uploads a
 * document with an expiry date, reveals the PAN with a reason and sees the reveal in Activity.
 */

test.use({ storageState: HR_STATE });

test.afterAll(async () => {
  await closePeopleDb();
});

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const PAN = 'QWERT5678Z';

const tab = async (page: Page, name: string) => {
  await page.getByRole('tab', { name, exact: true }).click();
  await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
};

test('HR completes an employee record, a second person approves, and the reveal is logged', async ({
  page,
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);

  // ── Find the employee in the directory.
  await page.goto('/staff/people');
  await page.getByPlaceholder('Search by name, code, title or department').fill('Isha');
  const row = page.getByText('Isha Demo-Banerjee', { exact: true }).locator('visible=true').first();
  await row.click();
  await page.getByRole('link', { name: 'Open record' }).click();
  await expect(
    page.getByRole('heading', { name: 'Isha Demo-Banerjee', exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByText(/\d+ missing/).first()).toBeVisible();

  // ── Profile: personal details.
  await page.getByRole('button', { name: /Edit.*Personal and contact/ }).click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('Preferred name').fill('Ish');
  await dialog.getByRole('combobox', { name: 'Blood group' }).click();
  await page.getByRole('option', { name: 'B+', exact: true }).click();
  await dialog.getByLabel('Personal email').fill('not an email');
  await expect(dialog.getByText('Enter a valid email address.')).toBeVisible(); // inline validation
  await dialog.getByLabel('Personal email').fill('ish.private@example.test');
  await expect(dialog.getByText('Enter a valid email address.')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Ish', { exact: true })).toBeVisible();

  // ── Profile: a family member, then a PF nomination whose shares are checked as you type.
  await page.getByRole('button', { name: /Add.*Family members/ }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Full name').fill('Dev Demo-Banerjee');
  await dialog.getByLabel('Relation').fill('Brother');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Dev Demo-Banerjee')).toBeVisible();

  await page.getByRole('button', { name: /Add.*Provident fund/ }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Fill from family members' }).click();
  await page.getByRole('option', { name: /Dev Demo-Banerjee/ }).click();
  await dialog.getByLabel('Share (%)').fill('60');
  await dialog.getByRole('button', { name: 'Add a nominee' }).click();
  await dialog.getByLabel('Full name').last().fill('Mala Demo-Banerjee');
  await dialog.getByLabel('Relation').last().fill('Mother');
  await dialog.getByLabel('Share (%)').last().fill('30');
  await expect(dialog.getByText('Total 90.00 %')).toBeVisible();
  await expect(
    dialog.getByText('The shares must add up to exactly 100 % before you can save.'),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeVisible(); // refused: the total is not 100 %
  await dialog.getByLabel('Share (%)').last().fill('40');
  await expect(dialog.getByText('Total 100.00 %')).toBeVisible();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('60.00%')).toBeVisible();
  await expect(page.getByText('40.00%')).toBeVisible();

  // ── Job: the employee code is issued once.
  await tab(page, 'Job');
  // On a 360 px phone the button stays clear of the card's heading.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: size.height });
  const heading = await page
    .getByRole('heading', { name: 'Employment', exact: true })
    .boundingBox();
  const issue = await page.getByRole('button', { name: 'Issue employee code' }).boundingBox();
  expect(issue!.y).toBeGreaterThanOrEqual(heading!.y + heading!.height);
  await page.setViewportSize(size);
  await page.getByRole('button', { name: 'Issue employee code' }).click();
  await expect(page.getByTestId('employee-code')).toHaveText(/^DHE\d{4}$/);
  await expect(page.getByRole('button', { name: 'Issue employee code' })).toHaveCount(0);

  // ── Identifiers and bank: both wait for a second person.
  await tab(page, 'Identifiers');
  await page.getByRole('button', { name: /Add.*PAN/ }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('PAN').fill('abc');
  await expect(dialog.getByText('A PAN is five letters, four digits, one letter.')).toBeVisible();
  await dialog.getByLabel('PAN').fill(PAN.toLowerCase());
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Change waiting for approval').first()).toBeVisible();
  await expect(page.getByText(/You made this change/).first()).toBeVisible();
  await expect(page.getByTestId('masked-pan')).toHaveCount(0); // nothing is in force yet

  await page.getByRole('button', { name: 'Add', exact: true }).last().click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Bank', { exact: true }).fill('Demo Bank (invented)');
  await dialog.getByLabel('IFSC').fill('DEMO0001234');
  await dialog.getByLabel('Account number', { exact: true }).fill('445566778899');
  await dialog.getByLabel('Confirm account number').fill('445566778890');
  await expect(dialog.getByText('The two account numbers are different.')).toBeVisible();
  await dialog.getByLabel('Confirm account number').fill('445566778899');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(dialog).toHaveCount(0);

  // ── A second HR administrator approves both.
  const approver = await browser.newContext({
    baseURL: baseURL!,
    storageState: HR2_STATE,
    reducedMotion: 'reduce',
  });
  const second = await approver.newPage();
  const goto = second.goto.bind(second);
  second.goto = async (url, options) => {
    const response = await goto(url, options);
    await hydrated(second);
    return response;
  };
  await second.goto(`/staff/people/${await personIdBySeat('POS-0008')}`);
  await tab(second, 'Identifiers');
  for (let i = 0; i < 2; i += 1) {
    await second.getByRole('button', { name: 'Approve', exact: true }).first().click();
    await expect(second.getByText('Approved', { exact: true }).first()).toBeVisible();
    await second.reload();
    await hydrated(second);
    await tab(second, 'Identifiers');
  }
  await approver.close();

  // ── Back with HR: the value in force is masked; revealing it needs a reason.
  await page.reload();
  await hydrated(page);
  await tab(page, 'Identifiers');
  await expect(page.getByTestId('masked-pan')).toHaveText(/^XXXXXX\d{3}Z$/);
  await expect(page.getByTestId('masked-bank')).toHaveText('XXXXXX8899');
  await expect(page.locator('body')).not.toContainText(PAN);
  await page.getByRole('button', { name: /Reveal.*PAN/ }).click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('Reason').fill('abc');
  await dialog.getByRole('button', { name: 'Reveal' }).click();
  await expect(dialog.getByText('Write at least 5 characters.')).toBeVisible();
  await dialog.getByLabel('Reason').fill('Form 16 correction request');
  await dialog.getByRole('button', { name: 'Reveal' }).click();
  await expect(dialog.getByTestId('revealed-value')).toHaveText(PAN);
  await dialog.getByRole('button', { name: 'Hide and close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(PAN);

  // ── Documents: upload one with an expiry date.
  await tab(page, 'Documents');
  await page.getByRole('button', { name: 'Upload document' }).first().click();
  dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Document type' }).click();
  await page.getByRole('option', { name: 'Medical fitness certificate' }).click();
  await dialog.getByLabel('Title').fill('Fitness certificate 2026');
  // The file is checked before anything is sent: a text file is refused with a clear message.
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(dialog.getByText('Expires', { exact: false }).first()).toBeVisible();
  // Expiry date: open the picker, go three months ahead and pick the 15th.
  await dialog.getByLabel('Expires on').click();
  const picker = page.getByRole('dialog', { name: 'Pick a date' });
  for (let i = 0; i < 3; i += 1) await picker.getByRole('button', { name: 'Next month' }).click();
  await picker.getByRole('button', { name: / 15 [A-Za-z]+ \d{4}$/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(dialog.getByText('This kind of document needs an expiry date.')).toHaveCount(0);
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(dialog.getByText(/This file type is not accepted here/)).toBeVisible();
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'fitness.pdf', mimeType: 'application/pdf', buffer: PDF });
  await expect(dialog.getByText('fitness.pdf')).toBeVisible();
  await expect(dialog.getByText(/Looks good/).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Fitness certificate 2026', { exact: true })).toBeVisible();
  await expect(page.getByText(/Valid until/)).toBeVisible();
  await page.getByRole('button', { name: /View.*Fitness certificate 2026/ }).click();
  await expect(page.getByRole('dialog').getByText('Version 1')).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // ── Activity: the reveal, with its reason, and the other changes. (Audit rows are append-only, so
  // rows of earlier runs on this database may be listed too: each assertion needs at least one.)
  await tab(page, 'Activity');
  await expect(page.getByText('Value revealed').first()).toBeVisible();
  await expect(page.getByText(/Reason: Form 16 correction request/).first()).toBeVisible();
  await expect(page.getByText('Identifier change proposed').first()).toBeVisible();
  await expect(page.getByText('Identifier change approved').first()).toBeVisible();
  await expect(page.getByText('Document added').first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(PAN);
  await settle(page);
});
