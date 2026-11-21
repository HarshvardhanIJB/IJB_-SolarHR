import { expect, test } from '../auth/fixtures';
import { MAKER_STATE } from './env';
import { closeCompDb, draftVersionIdOf, structureIdByCode } from './db';
import { sessionFrom } from './support';

test.afterAll(async () => {
  await closeCompDb();
});

/** The designer is usable with the keyboard alone: add a component, reorder, edit a formula, save. */
test('the designer works from the keyboard', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const { page, context } = await sessionFrom(browser, baseURL!, MAKER_STATE);
  const structure = await structureIdByCode('HEAVY');
  const version = await draftVersionIdOf('HEAVY');
  await page.goto(`/staff/compensation/structures/${structure}/versions/${version}`);
  await expect(page.getByTestId('designer-components')).toBeVisible();

  // Move "Basic" down with the keyboard.
  const down = page.getByRole('button', { name: 'Move Basic down' });
  await down.focus();
  await page.keyboard.press('Enter');
  const names = page.locator('[data-testid^="component-"] .font-medium');
  await expect(names.first()).toHaveText('House rent allowance');

  // Edit a formula by focusing it and typing.
  const formula = page.getByRole('textbox', { name: 'Formula of House rent allowance' });
  await formula.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('round_rupee(basic * 40%)');
  await expect(formula).toHaveValue('round_rupee(basic * 40%)');

  // Remove a component and add it back through the combobox.
  await page.getByRole('button', { name: 'Remove Mobile allowance' }).focus();
  await page.keyboard.press('Enter');
  const add = page.getByRole('combobox', { name: 'Add a component', exact: true });
  await add.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Mobile');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('designer-components')).toContainText('Mobile allowance');

  // Save with the keyboard.
  await page.getByRole('button', { name: 'Save draft' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Draft saved')).toBeVisible();
  await context.close();
});
