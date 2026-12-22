import { expect, test } from '../auth/fixtures';
import { pickOption, sessionFrom } from '../compensation/support';
import {
  APPROVER_STATE,
  BUDGET,
  CYCLE_NAME,
  HR_STATE,
  MANAGER_STATE,
  REVISED_RUPEES,
  SEAT,
} from './env';
import { closeCompDb, nextDay, personIdBySeat, query } from './db';

/*
 * The main story, with three people. HR proposes a revision for the site engineer; she is not asked
 * for the amount anywhere on screen; the proposer cannot approve it, a second administrator does, and
 * the revision shows as approved with its letter on the way. Then the head of projects proposes an
 * increment for her in the open cycle, and HR approves it in bulk: a pay revision follows, the
 * budget counts it, and no amount appears on the page of the manager. Last, in a second cycle, the same
 * proposal is approved on a phone by opening its row: the proposer sees no decision button there, the
 * second administrator sees them, and the step that does not apply to a pay inside the band is not listed.
 */

test.afterAll(async () => {
  await closeCompDb();
});

const personName = async () =>
  (
    await query<{ full_name: string }>(`select full_name from people where id = $1`, [
      await personIdBySeat(SEAT),
    ])
  )[0]!.full_name;

test('propose a revision, approve it, propose increments, approve in bulk', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const hr = (await sessionFrom(browser, baseURL!, HR_STATE)).page;
  const approver = await sessionFrom(browser, baseURL!, APPROVER_STATE);
  const second = approver.page;
  const head = await sessionFrom(browser, baseURL!, MANAGER_STATE);
  const manager = head.page;
  const name = await personName();

  // 1. HR proposes a revision from today for the site engineer.
  await hr.goto('/staff/compensation/revisions');
  await hr.getByRole('button', { name: 'New revision' }).click();
  const sheet = hr.getByRole('dialog');
  await pickOption(hr, 'Person', name);
  await sheet.getByLabel('New annual pay', { exact: true }).last().fill(REVISED_RUPEES);
  await expect(sheet.getByText(/The band for this grade on that date/)).toBeVisible();
  await sheet.getByTestId('revision-submit').click();
  await expect(hr.getByText('Revision proposed. It waits for approval.').first()).toBeVisible();
  // The phone's row is in the page too, hidden at this width.
  await expect(hr.getByText('Waiting for approval').locator('visible=true').first()).toBeVisible();
  // The figure is nowhere in the page, and the proposer cannot approve their own revision.
  await expect(hr.locator('body')).not.toContainText('7,50,000');
  await hr.getByText(name, { exact: true }).locator('visible=true').first().click();
  await expect(hr.getByTestId('revision-detail')).toBeVisible();
  await expect(hr.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  const proposed = await query<{ band_state: string; letter_status: string; status: string }>(
    `select r.band_state, r.letter_status, a.status
       from pay_revisions r join pay_assignments a on a.id = r.assignment_id
      where r.corrects_revision_id is null and r.increment_item_id is null`,
  );
  expect(proposed).toEqual([
    { band_state: 'within', letter_status: 'waiting_approval', status: 'pending' },
  ]);

  // 2. A second administrator approves it from the revision.
  await second.goto('/staff/compensation/revisions');
  await second.getByText(name, { exact: true }).locator('visible=true').first().click();
  const approveButton = second.getByRole('button', { name: 'Approve', exact: true });
  await expect(approveButton).toBeVisible();
  const decided = second.waitForResponse((r) => r.url().includes('approvals.request.approve'));
  await approveButton.click();
  expect((await decided).status()).toBe(200);
  await second.goto('/staff/compensation/revisions');
  await expect(
    second.getByText('Approved', { exact: true }).locator('visible=true').first(),
  ).toBeVisible();
  // The letter is queued for the worker (a letter needs the worker's browser: made outside this test).
  await expect(second.getByText('Being made').locator('visible=true').first()).toBeVisible();
  const approved = await query<{ letter_status: string; status: string }>(
    `select r.letter_status, a.status
       from pay_revisions r join pay_assignments a on a.id = r.assignment_id
      where r.increment_item_id is null`,
  );
  expect(approved).toEqual([{ letter_status: 'queued', status: 'active' }]);
  const audit = await query<{ action: string; metadata: Record<string, unknown> }>(
    `select action, metadata from audit_log where entity_type = 'compensation.revision' order by seq desc limit 1`,
  );
  expect(audit[0]!.action).toBe('compensation.revision.propose');
  expect(JSON.stringify(audit[0])).not.toContain('75000000');

  // 3. The head of projects proposes an increment in the open cycle; no amounts on their screen.
  await manager.goto('/staff/compensation/increments');
  await manager.getByText(CYCLE_NAME, { exact: true }).locator('visible=true').first().click();
  await expect(manager).toHaveURL(/\/staff\/compensation\/increments\/[0-9a-f-]+$/);
  await manager.getByTestId('propose-increment').click();
  await pickOption(manager, 'Person', name);
  await manager.getByLabel('Rise in percent', { exact: true }).last().fill('8');
  await manager.getByTestId('increment-submit').click();
  await expect(manager.getByText('Increment proposed. It waits for HR.').first()).toBeVisible();
  await expect(
    manager.getByText('8%', { exact: true }).locator('visible=true').first(),
  ).toBeVisible();
  await expect(
    manager.getByText('Waiting for approval').locator('visible=true').first(),
  ).toBeVisible();
  await expect(manager.getByText('Budget', { exact: true })).toHaveCount(0);
  await expect(manager.locator('body')).not.toContainText('₹');
  // The manager cannot decide it.
  await expect(manager.getByTestId('approve-selected')).toHaveCount(0);

  // 4. HR approves it in bulk from the cycle: a revision follows and the budget counts it.
  await hr.goto('/staff/compensation/increments');
  await hr.getByText(CYCLE_NAME, { exact: true }).locator('visible=true').first().click();
  await expect(hr.getByText('Budget', { exact: true }).first()).toBeVisible();
  const row = hr.getByRole('row', { name: new RegExp(name) });
  await row.getByRole('checkbox').check();
  const approve = hr.getByTestId('approve-selected');
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(hr.getByText('1 increment approved.').first()).toBeVisible();
  await expect(
    hr.getByText('Approved', { exact: true }).locator('visible=true').first(),
  ).toBeVisible();
  const made = await query<{ letter_status: string; item: string }>(
    `select r.letter_status, i.status as item
       from pay_revisions r join increment_items i on i.id = r.increment_item_id`,
  );
  expect(made).toEqual([{ letter_status: 'queued', item: 'applied' }]);
  // The next revision of the same person now stands behind the cycle's: two approved, in order.
  await hr.goto('/staff/compensation/revisions');
  await expect(hr.getByText('Being made').locator('visible=true').first()).toBeVisible();

  // 5. A second cycle, on a phone: the head proposes a small rise; only the second administrator can decide it.
  const SECOND_CYCLE = 'Mid-year increments';
  const [firstCycle] = await query<{ day: string }>(
    `select effective_from::text as day from increment_cycles where name = $1`,
    [CYCLE_NAME],
  );
  const opened = await hr.context().request.post('/api/trpc/compensation.increments.open?batch=1', {
    data: {
      0: { cycle: { name: SECOND_CYCLE, effectiveFrom: nextDay(firstCycle!.day), budget: BUDGET } },
    },
  });
  expect(opened.ok(), await opened.text()).toBe(true);
  await manager.goto('/staff/compensation/increments');
  await manager.getByText(SECOND_CYCLE, { exact: true }).locator('visible=true').first().click();
  await expect(manager).toHaveURL(/\/staff\/compensation\/increments\/[0-9a-f-]+$/);
  await manager.getByTestId('propose-increment').click();
  await pickOption(manager, 'Person', name);
  await manager.getByLabel('Rise in percent', { exact: true }).last().fill('1');
  await manager.getByTestId('increment-submit').click();
  await expect(manager.getByText('Increment proposed. It waits for HR.').first()).toBeVisible();
  // The proposer opens the row: the approval is there in words, with no button to decide it.
  await manager.getByText(name, { exact: true }).locator('visible=true').first().click();
  const proposalSheet = manager.getByRole('dialog');
  await expect(
    proposalSheet.getByText(/Waiting for the approver to decide\.|You made this change/),
  ).toBeVisible();
  await expect(proposalSheet.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await expect(proposalSheet.getByRole('button', { name: 'Send back' })).toHaveCount(0);
  await expect(proposalSheet.getByRole('button', { name: 'Reject' })).toHaveCount(0);
  await manager.keyboard.press('Escape');

  const phone = await browser.newContext({
    baseURL: baseURL!,
    storageState: APPROVER_STATE,
    viewport: { width: 360, height: 780 },
    reducedMotion: 'reduce',
  });
  const small = await phone.newPage();
  await small.goto('/staff/compensation/increments');
  await small.getByText(SECOND_CYCLE, { exact: true }).locator('visible=true').first().click();
  await expect(small).toHaveURL(/\/staff\/compensation\/increments\/[0-9a-f-]+$/);
  // The phone has no checkboxes: the row opens the proposal with its approval.
  await small.getByText(name, { exact: true }).locator('visible=true').first().click();
  const detail = small.getByRole('dialog');
  await expect(detail.getByText('Proposed rise')).toBeVisible();
  await expect(detail.getByText('1%', { exact: true })).toBeVisible();
  await expect(detail.getByText('Waiting for approval').first()).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Send back' })).toBeVisible();
  await expect(detail.getByRole('button', { name: 'Reject' })).toBeVisible();
  // Inside the grade band the extra step is not asked of anyone, so it is not listed as one to come.
  await expect(detail).not.toContainText('Outside the grade band');
  await expect(detail).not.toContainText('Later');
  await detail.getByRole('button', { name: 'Approve', exact: true }).click();
  // What the person sees: the sheet's own status turns to Approved. (The first "Approved" in the page is the
  // list's hidden desktop table cell once the list has refreshed, so it is not the thing to wait for.)
  await expect(detail.getByTestId('proposal-status')).toHaveText('Approved');
  await expect(detail.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  const secondItems = await query<{ status: string }>(
    `select i.status from increment_items i join increment_cycles c on c.id = i.cycle_id where c.name = $1`,
    [SECOND_CYCLE],
  );
  expect(secondItems).toEqual([{ status: 'applied' }]);
  await phone.close();

  await approver.context.close();
  await head.context.close();
});
