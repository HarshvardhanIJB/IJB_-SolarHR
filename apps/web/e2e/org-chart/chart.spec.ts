import { expect, test } from '../auth/fixtures';
import {
  canvasOf,
  closeWithEscape,
  expectControlsClear,
  openChart,
  searchSeat,
  seatCard,
} from './helpers';

/*
 * The org chart on the demo organisation (15 invented seats: 3 vacant, 1 frozen, 1 planned, one
 * reporting line still unconfirmed). Read-only: nothing here changes data.
 */

test.describe('org chart', () => {
  test('draws the seed organisation: clusters per department, seats as cards, vacancies marked', async ({
    page,
  }) => {
    await openChart(page, { asOf: '2025-01-01' });
    await expect(page.getByRole('heading', { name: 'Organisation chart' })).toBeVisible();
    await expect(page.getByText('15 positions · 3 vacant')).toBeVisible();
    // Ten departments hold the fifteen seats.
    await expect(page.locator('[data-block]')).toHaveCount(10);
    // The opening view shows readable cards, vacant seats dashed with a Hire action.
    await expect(seatCard(page, /Ananya Demo-Sen/)).toBeVisible();
    await expect(page.locator('[role="treeitem"][data-vacant]').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^Hire/ }).first()).toBeVisible();
    await expectControlsClear(page);
    // The opening zoom is readable (at least 85 %).
    expect(
      Number.parseInt((await page.getByTestId('zoom-level').textContent())!, 10),
    ).toBeGreaterThanOrEqual(85);
    // Lines: one per seat that has a manager; the unconfirmed one is dashed (all of them after fit).
    await page.getByRole('button', { name: 'Fit to screen' }).click();
    await expect(page.getByTestId('zoom-level')).not.toHaveText('85%');
    await expect(page.locator('[data-edge]')).toHaveCount(14);
    await expect(page.locator('[data-edge][data-inferred]')).toHaveCount(1);
  });

  test('search pans and zooms to a seat, highlights and focuses it, and keeps it clear of the controls', async ({
    page,
  }) => {
    await openChart(page, { asOf: '2025-01-01' });
    await searchSeat(page, 'Neha', /Neha Demo-Kapoor/);
    const card = seatCard(page, /Neha Demo-Kapoor/);
    await expect(card).toBeFocused();
    await expect(page.getByTestId('zoom-level')).toHaveText('100%');
    // Centred in the chart area, highlighted.
    const area = (await page.getByTestId('org-chart-viewport').boundingBox())!;
    const box = (await card.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - (area.x + area.width / 2))).toBeLessThan(40);
    expect(Math.abs(box.y + box.height / 2 - (area.y + area.height / 2))).toBeLessThan(40);
    await expect(card).toHaveClass(/ring-4/);
    await expectControlsClear(page);
    // A seat inside a collapsed department is found too: the department opens.
    await page.getByRole('button', { name: 'Collapse Site Execution' }).click();
    await expect(page.getByRole('button', { name: 'Expand Site Execution' })).toBeVisible();
    await searchSeat(page, 'Neha', /Neha Demo-Kapoor/);
    await expect(seatCard(page, /Neha Demo-Kapoor/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Expand Site Execution' })).toHaveCount(0);
  });

  test('collapses and expands a subtree (with the hidden headcount) and a department', async ({
    page,
  }) => {
    await openChart(page, { asOf: '2025-01-01' });
    await searchSeat(page, 'Farhan', /Farhan Demo-Sheikh/);
    const head = seatCard(page, /Farhan Demo-Sheikh/);
    await expect(seatCard(page, /Lakshmi Demo-Menon/)).toBeVisible();
    await head.getByTestId('collapse-toggle').click();
    // Three seats hide under Head of Engineering, one of them vacant.
    await expect(head.getByTestId('collapse-toggle')).toContainText('+3');
    await expect(head.getByTestId('collapse-toggle')).toContainText('1 open');
    await expect(seatCard(page, /Lakshmi Demo-Menon/)).toHaveCount(0);
    await expect(head).toHaveAttribute('aria-expanded', 'false');
    await head.getByTestId('collapse-toggle').click();
    await expect(seatCard(page, /Lakshmi Demo-Menon/)).toBeVisible();
    await expect(head).toHaveAttribute('aria-expanded', 'true');
    // A department collapses to one summary block and opens again.
    await page.getByRole('button', { name: 'Collapse Engineering & Design' }).click();
    await expect(page.getByRole('button', { name: 'Expand Engineering & Design' })).toBeVisible();
    await expect(seatCard(page, /Farhan Demo-Sheikh/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Expand Engineering & Design' }).click();
    await expect(seatCard(page, /Farhan Demo-Sheikh/)).toBeVisible();
  });

  test('zoomed out, cards condense to dots with a headcount per department', async ({ page }) => {
    await openChart(page, { asOf: '2025-01-01' });
    for (let i = 0; i < 4; i++)
      await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
    await expect(page.getByRole('treeitem')).toHaveCount(0);
    const engineering = page.locator('[data-block][data-department="Engineering & Design"]');
    await expect(engineering).toContainText('3');
    await expect(engineering.locator('[data-dot]').first()).toBeVisible();
    // Zoom back in: cards return.
    await page.getByRole('button', { name: 'Fit to screen' }).click();
    for (let i = 0; i < 3; i++)
      await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(page.getByRole('treeitem').first()).toBeVisible();
  });

  test('a vacant seat opens the requisition draft with the right pre-filled values and no save', async ({
    page,
  }) => {
    const writes: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().includes('/api/trpc')) writes.push(r.url());
    });
    await openChart(page, { asOf: '2025-01-01' });
    // The vacant Design Engineer seat under the Senior Design Engineer.
    await page.getByRole('combobox', { name: 'Find a position or person' }).click();
    await page.keyboard.type('Design Engineer (Vacant)');
    await page
      .getByRole('option', { name: /Design Engineer \(Vacant\)/ })
      .first()
      .click();
    const vacant = page.locator('[role="treeitem"][data-vacant]:focus');
    await expect(vacant).toBeVisible();
    await vacant.getByRole('button', { name: /^Hire/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Requisition draft' });
    await expect(sheet).toBeVisible();
    const draft = sheet.getByTestId('requisition-draft');
    await expect(draft).toContainText('New seat');
    await expect(draft).toContainText('Design Engineer');
    await expect(draft).toContainText('Engineering & Design');
    await expect(draft).toContainText('L6');
    await expect(draft).toContainText('POS-0006');
    await expect(draft).toContainText('Senior Design Engineer');
    await expect(draft).toContainText('DHE');
    await expect(draft).toContainText('Pune');
    // Read only; one clearly labelled next step (the hiring module creates the draft when it is
    // taken, see e2e/hiring); nothing is saved while reading.
    await expect(sheet.getByRole('textbox')).toHaveCount(0);
    const next = sheet.getByRole('button', { name: 'Continue to requisition' });
    await expect(next).toBeEnabled();
    await expect(sheet).toContainText('Nothing is sent for approval');
    expect(writes).toEqual([]);
    await closeWithEscape(page, sheet);
  });

  test('selecting a seat opens the inspector with the position summary and a link to the record', async ({
    page,
  }) => {
    await openChart(page, { asOf: '2025-01-01' });
    await searchSeat(page, 'Sameer', /Sameer Demo-Patil/);
    await seatCard(page, /Sameer Demo-Patil/).click();
    const inspector = page.getByRole('complementary', { name: 'Sameer Demo-Patil' });
    await expect(inspector).toBeVisible();
    await expect(inspector.getByTestId('seat-inspector')).toContainText('Senior Design Engineer');
    await expect(inspector.getByTestId('seat-inspector')).toContainText('POS-0005');
    await expect(inspector.getByTestId('seat-inspector')).toContainText('Head of Engineering');
    await expect(inspector.getByRole('link', { name: 'Open full record' })).toHaveAttribute(
      'href',
      /\/staff\/organisation\/positions\/.+/,
    );
    await page.keyboard.press('Escape');
    await expect(inspector).toBeHidden();
  });

  test('a date in the past shows the organisation as it was (empty before it existed)', async ({
    page,
  }) => {
    await openChart(page, { asOf: '2024-01-15', empty: true });
    await expect(page.getByText('0 positions · 0 vacant')).toBeVisible();
    await expect(page.getByTestId('chart-empty')).toBeVisible();
  });

  test('the outline lists the same tree with the same facts', async ({ page }) => {
    await openChart(page, { view: 'outline', asOf: '2025-01-01' });
    const outline = page.getByTestId('org-outline');
    await expect(outline.getByRole('treeitem')).toHaveCount(15);
    await expect(outline.getByRole('treeitem', { name: /Vacant Design Engineer/ })).toBeVisible();
    await expect(page.locator('[data-outline-id][data-inferred]')).toHaveCount(1);
    // Collapse the Head of Engineering: its three seats leave the list.
    const head = outline.getByRole('treeitem', { name: /Farhan Demo-Sheikh/ });
    await head.getByTestId('outline-toggle').first().click();
    await expect(outline.getByRole('treeitem')).toHaveCount(12);
    await head.getByTestId('outline-toggle').first().click();
    await expect(outline.getByRole('treeitem')).toHaveCount(15);
    // Filter.
    await page.getByRole('searchbox', { name: 'Filter the outline' }).fill('quality');
    await expect(outline.getByRole('treeitem', { name: /Quality Engineer/ })).toBeVisible();
    await expect(outline.getByRole('treeitem', { name: /Payroll Manager/ })).toHaveCount(0);
    // The chart is one switch away, and the view is in the address.
    await page.getByRole('radio', { name: 'Chart' }).click();
    await expect(canvasOf(page)).toBeVisible();
    await expect(page).toHaveURL(/view=chart/);
  });
});
