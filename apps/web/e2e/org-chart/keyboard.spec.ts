import { expect, test } from '../auth/fixtures';
import { closeWithEscape, openChart, seatCard, stableZoom } from './helpers';

/** The whole chart without a mouse: pan, zoom, move along the tree, act on seats, open sheets. */
test('the chart is operable by keyboard alone', async ({ page }) => {
  await openChart(page, { asOf: '2025-01-01' });
  const surface = page.getByRole('group', { name: 'Organisation chart' });
  const zoom = page.getByTestId('zoom-level');

  // Pan and zoom the surface with the keys it describes.
  await surface.focus();
  await expect(surface).toBeFocused();
  const world = page.getByTestId('org-chart-world');
  const before = (await world.boundingBox())!;
  await page.keyboard.press('ArrowLeft');
  await expect.poll(async () => (await world.boundingBox())!.x).toBeGreaterThan(before.x + 40);
  const before85 = await stableZoom(page);
  await page.keyboard.press('+');
  await expect(zoom).not.toHaveText(before85);
  const zoomed = await stableZoom(page);
  await page.keyboard.press('-');
  await expect(zoom).not.toHaveText(zoomed);
  await stableZoom(page);
  await page.keyboard.press('0');

  // Enter moves into the positions: the top seat.
  await page.keyboard.press('Enter');
  const top = seatCard(page, /Ananya Demo-Sen/);
  await expect(top).toBeFocused();
  await expect(top).toHaveAttribute('aria-level', '1');

  // Down goes to the first report, right and left to neighbours, up to the manager.
  await page.keyboard.press('ArrowDown');
  const first = page.locator('[role="treeitem"]:focus');
  await expect(first).toHaveAttribute('aria-level', '2');
  await expect(first).toHaveAttribute('aria-posinset', '1');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute('aria-posinset', '2');
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('[role="treeitem"]:focus')).toHaveAttribute('aria-posinset', '1');
  await page.keyboard.press('ArrowUp');
  await expect(top).toBeFocused();

  // Walk across the departments to the Head of Engineering.
  await page.keyboard.press('ArrowDown');
  for (let i = 0; i < 12; i++) {
    if ((await page.locator('[role="treeitem"]:focus').textContent())?.includes('Farhan')) break;
    await page.keyboard.press('ArrowRight');
  }
  const head = seatCard(page, /Farhan Demo-Sheikh/);
  await expect(head).toBeFocused();
  // The announcement names seat, holder, grade and what it reports to.
  await expect(head).toHaveAccessibleName(/Farhan Demo-Sheikh Head of Engineering L1/);
  await expect(head).toHaveAccessibleDescription(
    /Grade L1\. Engineering & Design\. Reports to Chief Executive Officer\. 2 direct reports/,
  );

  // E collapses and expands the reports; the label says so.
  await page.keyboard.press('e');
  await expect(head).toHaveAttribute('aria-expanded', 'false');
  await expect(head).toHaveAccessibleDescription(/Collapsed, 3 positions hidden/);
  await page.keyboard.press('e');
  await expect(head).toHaveAttribute('aria-expanded', 'true');

  // Down into the department to the vacant Design Engineer, then H opens the requisition draft.
  await page.keyboard.press('ArrowDown');
  await expect(seatCard(page, /Sameer Demo-Patil/)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const vacant = seatCard(page, /^Vacant Design Engineer/);
  await expect(vacant).toBeFocused();
  await page.keyboard.press('h');
  const requisition = page.getByRole('dialog', { name: 'Requisition draft' });
  await expect(requisition.getByTestId('requisition-draft')).toContainText('POS-0006');
  await closeWithEscape(page, requisition);

  // M opens the reporting-line sheet; the new manager is chosen with the keyboard.
  await vacant.focus();
  await page.keyboard.press('m');
  const reparent = page.getByRole('dialog', { name: 'Change reporting line' });
  await expect(reparent).toBeVisible();
  await expect(reparent.getByTestId('reparent-from')).toHaveText('Senior Design Engineer');
  const manager = reparent.getByRole('combobox', { name: 'New manager' });
  await manager.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Head of Engineering');
  await page.keyboard.press('Enter');
  await expect(reparent.getByTestId('reparent-to')).toHaveText('Head of Engineering');
  await expect(reparent.getByRole('button', { name: 'Send for approval' })).toBeEnabled();
  await closeWithEscape(page, reparent);
  await expect(vacant).toBeFocused();

  // The card's menu opens from the keyboard (Shift+F10) and Enter opens the inspector.
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Hire for this seat' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Change reporting line' })).toBeVisible();
  await page.keyboard.press('Escape');
  await vacant.focus();
  await page.keyboard.press('Enter');
  const inspector = page.getByRole('complementary', { name: 'Vacant' });
  await expect(inspector).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(inspector).toBeHidden();
});
