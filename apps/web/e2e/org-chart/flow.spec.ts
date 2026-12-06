import type { Page } from '@playwright/test';
import { businessDate } from '@solarhr/core';
import { expect, test } from '../auth/fixtures';
import { newSession } from '../org/session';
import { closeWithEscape, openChart, searchSeat, seatCard } from './helpers';
import { closeChartDb, managerCodeOf, seatId } from './support';

/*
 * Changing a reporting line from the chart: proposed by one person (drag, and once by keyboard),
 * shown as "change pending", decided by a second person, reflected "as of" the effective date;
 * loops are refused; the proposer cannot approve; an unconfirmed line is confirmed from the chart.
 * These change data: the setup project restores the demo organisation before every run.
 */

// The tests share the organisation's data: one after the other.
test.describe.configure({ mode: 'serial' });

test.afterAll(async () => {
  await closeChartDb();
});

/** A day counted from the organisation's today (its own time zone, never the machine's or UTC). */
const isoDay = (offsetDays: number) => {
  const d = new Date(`${businessDate('Asia/Kolkata')}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

/** Drags one card onto another with the mouse (pointer events, as a person would). */
async function dragCard(
  page: Page,
  from: ReturnType<Page['getByRole']>,
  to: ReturnType<Page['getByRole']>,
) {
  const a = (await from.boundingBox())!;
  const b = (await to.boundingBox())!;
  await page.mouse.move(a.x + 60, a.y + 40);
  await page.mouse.down();
  await page.mouse.move(a.x + 80, a.y + 60, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 14 });
  await page.mouse.up();
}

/** The chart's data as the signed-in user receives it (to read approval ids). */
async function chartNodes(page: Page) {
  const response = await page.request.get(
    `/api/trpc/org.chart.get?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: {} }))}`,
  );
  const body = (await response.json()) as {
    result: { data: { nodes: Record<string, unknown>[] } };
  }[];
  return body[0]!.result.data.nodes;
}

test('drag a seat onto a new manager: pending, approved by a second person, shown as of its date', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const maker = await newSession(browser, baseURL!, 'Maya Demo-Maker', ['hr_admin']);
  const approver = await newSession(browser, baseURL!, 'Arun Demo-Approver', ['hr_admin']);
  const head = await seatId('POS-0004');
  const senior = await seatId('POS-0005');
  const designer = await seatId('POS-0007');

  // Maker: Lakshmi's seat is dragged onto the Senior Design Engineer.
  await openChart(maker.page, { view: 'chart' });
  await searchSeat(maker.page, 'Lakshmi', /Lakshmi Demo-Menon/);
  const lakshmi = seatCard(maker.page, /Lakshmi Demo-Menon/);
  const sameer = seatCard(maker.page, /Sameer Demo-Patil/);
  await expect(sameer).toBeVisible();
  await expect(maker.page.locator(`[data-edge="${head}>${designer}"]`)).toHaveCount(1);
  await dragCard(maker.page, lakshmi, sameer);

  const sheet = maker.page.getByRole('dialog', { name: 'Change reporting line' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByTestId('reparent-from')).toHaveText('Head of Engineering');
  await expect(sheet.getByTestId('reparent-to')).toHaveText('Senior Design Engineer');
  // A same-department move: no cross-department warning, and no loop.
  await expect(sheet.getByText('This crosses departments')).toHaveCount(0);
  await expect(sheet.getByText('That would make a loop')).toHaveCount(0);
  await sheet.getByLabel('Reason').fill('Pairs with the senior designer');
  await sheet.getByRole('button', { name: 'Send for approval' }).click();
  await expect(maker.page.getByText('Sent for approval').first()).toBeVisible();

  // The chart shows the seat as "change pending" and the line has not moved yet.
  await expect(maker.page.locator(`[data-seat-id="${designer}"][data-pending="true"]`)).toHaveCount(
    1,
  );
  await expect(
    seatCard(maker.page, /Lakshmi Demo-Menon/).getByTestId('pending-chip'),
  ).toBeVisible();
  await expect(maker.page.locator(`[data-edge="${head}>${designer}"]`)).toHaveCount(1);
  await expect(maker.page.locator(`[data-edge="${senior}>${designer}"]`)).toHaveCount(0);
  expect(await managerCodeOf('POS-0007', isoDay(0))).toBe('POS-0004');

  // The maker cannot approve: the panel says why and offers no Approve button, and the server refuses.
  await seatCard(maker.page, /Lakshmi Demo-Menon/).click();
  const makerPanel = maker.page.getByTestId('inspector-approval');
  await expect(makerPanel).toContainText(
    'You made this change. A second person has to approve it.',
  );
  await expect(makerPanel.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  const pending = (await chartNodes(maker.page)).find((n) => n.id === designer)!;
  const approvalId = (pending.pending as { approvalRequestId: string }).approvalRequestId;
  const refused = await maker.page.request.post('/api/trpc/approvals.request.approve?batch=1', {
    data: { 0: { id: approvalId } },
  });
  expect(refused.ok()).toBe(false);
  expect(await managerCodeOf('POS-0007', isoDay(0))).toBe('POS-0004');

  // Approver: sees the pending seat, opens it and approves.
  await openChart(approver.page, { view: 'chart' });
  await searchSeat(approver.page, 'Lakshmi', /Lakshmi Demo-Menon/);
  await expect(
    seatCard(approver.page, /Lakshmi Demo-Menon/).getByTestId('pending-chip'),
  ).toBeVisible();
  await seatCard(approver.page, /Lakshmi Demo-Menon/).click();
  const panel = approver.page.getByTestId('inspector-approval');
  await panel.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(approver.page.getByText('Approved').first()).toBeVisible();

  // The chart updates: no longer pending, the line goes through the Senior Design Engineer.
  await expect(
    approver.page.locator(`[data-seat-id="${designer}"][data-pending="true"]`),
  ).toHaveCount(0);
  await expect(approver.page.locator(`[data-edge="${senior}>${designer}"]`)).toHaveCount(1);
  await expect(approver.page.locator(`[data-edge="${head}>${designer}"]`)).toHaveCount(0);
  expect(await managerCodeOf('POS-0007', isoDay(0))).toBe('POS-0005');

  // The maker's chart follows (reload); as of yesterday the old line still shows.
  await openChart(maker.page, { view: 'chart' });
  await expect(maker.page.locator(`[data-edge="${senior}>${designer}"]`)).toHaveCount(1);
  await openChart(maker.page, { view: 'chart', asOf: isoDay(-1) });
  await expect(maker.page.locator(`[data-edge="${head}>${designer}"]`)).toHaveCount(1);
  await expect(maker.page.locator(`[data-edge="${senior}>${designer}"]`)).toHaveCount(0);

  await maker.context.close();
  await approver.context.close();
});

test('change a reporting line with the keyboard alone', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const maker = await newSession(browser, baseURL!, 'Kiran Demo-Keyboard', ['hr_admin']);
  const approver = await newSession(browser, baseURL!, 'Tara Demo-Approver', ['hr_admin']);
  const head = await seatId('POS-0004');
  const senior = await seatId('POS-0005');
  const vacantSeat = await seatId('POS-0006');
  const page = maker.page;

  await openChart(page, { view: 'chart' });
  // Search by keyboard to the vacant Design Engineer, then M, the new manager, Enter on the button.
  const search = page.getByRole('combobox', { name: 'Find a position or person' });
  await search.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Design Engineer (Vacant)');
  await page.keyboard.press('Enter');
  const vacant = page.locator('[role="treeitem"][data-vacant]:focus');
  await expect(vacant).toBeVisible();
  await page.keyboard.press('m');
  const sheet = page.getByRole('dialog', { name: 'Change reporting line' });
  await expect(sheet.getByTestId('reparent-from')).toHaveText('Senior Design Engineer');
  const manager = sheet.getByRole('combobox', { name: 'New manager' });
  await manager.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.type('Head of Engineering');
  await page.keyboard.press('Enter');
  await expect(sheet.getByTestId('reparent-to')).toHaveText('Head of Engineering');
  const submit = sheet.getByRole('button', { name: 'Send for approval' });
  await submit.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Sent for approval').first()).toBeVisible();
  await expect(vacant.or(seatCard(page, /^Vacant Design Engineer/)).first()).toBeVisible();
  await expect(page.locator(`[data-seat-id="${vacantSeat}"][data-pending="true"]`)).toHaveCount(1);

  // Approver decides from the same seat.
  await openChart(approver.page, { view: 'chart' });
  await searchSeat(approver.page, 'Design Engineer (Vacant)', /Design Engineer \(Vacant\)/);
  await approver.page.locator('[role="treeitem"][data-vacant]:focus').click();
  await approver.page
    .getByTestId('inspector-approval')
    .getByRole('button', { name: 'Approve', exact: true })
    .click();
  await expect(approver.page.getByText('Approved').first()).toBeVisible();
  // Dated today (the default): the line moved to the Head of Engineering.
  await openChart(page, { view: 'chart' });
  await expect(page.locator(`[data-edge="${head}>${vacantSeat}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-edge="${senior}>${vacantSeat}"]`)).toHaveCount(0);
  expect(await managerCodeOf('POS-0006', isoDay(0))).toBe('POS-0004');

  await maker.context.close();
  await approver.context.close();
});

test('a loop is refused: dropping a seat on one of its own reports, and choosing one by hand', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  const user = await newSession(browser, baseURL!, 'Lena Demo-Loop', ['hr_admin']);
  const page = user.page;
  await openChart(page, { view: 'chart' });
  await searchSeat(page, 'Farhan', /Farhan Demo-Sheikh/);
  const head = seatCard(page, /Farhan Demo-Sheikh/);
  const report = seatCard(page, /Sameer Demo-Patil/);
  await expect(report).toBeVisible();
  await dragCard(page, head, report);
  const sheet = page.getByRole('dialog', { name: 'Change reporting line' });
  await expect(sheet.getByText('That would make a loop')).toBeVisible();
  await expect(sheet.getByTestId('reparent-to')).toHaveText('Senior Design Engineer');
  await expect(sheet.getByRole('button', { name: 'Send for approval' })).toBeDisabled();
  // Own reports are not offered as managers at all.
  const manager = sheet.getByRole('combobox', { name: 'New manager' });
  await manager.click();
  await page.keyboard.type('Sameer');
  await expect(page.getByRole('option', { name: /Senior Design Engineer/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await closeWithEscape(page, sheet);
  // Nothing was proposed.
  await expect(
    page.locator(`[data-seat-id="${await seatId('POS-0004')}"][data-pending="true"]`),
  ).toHaveCount(0);
  await user.context.close();
});

test('an unconfirmed line is confirmed from the chart', async ({ browser, baseURL }) => {
  test.setTimeout(180_000);
  const user = await newSession(browser, baseURL!, 'Cora Demo-Confirm', ['hr_admin']);
  const page = user.page;
  await openChart(page, { view: 'chart' });
  await expect(page.locator('[data-edge][data-inferred]')).toHaveCount(1);
  await searchSeat(page, 'Quality Engineer', /Quality Engineer/);
  const quality = page.locator('[role="treeitem"][data-inferred]');
  await expect(quality).toBeVisible();
  await quality.getByRole('button', { name: 'Actions for this position' }).click();
  await page.getByRole('menuitem', { name: 'Confirm reporting line' }).click();
  await expect(page.getByText('Reporting line confirmed').first()).toBeVisible();
  await expect(page.locator('[data-edge][data-inferred]')).toHaveCount(0);
  await expect(page.locator('[role="treeitem"][data-inferred]')).toHaveCount(0);
  // It stays confirmed after a reload.
  await openChart(page, { view: 'chart' });
  await expect(page.locator('[data-edge][data-inferred]')).toHaveCount(0);
  await user.context.close();
});
