import { expect, test } from '../auth/fixtures';
import { closeOrgDb, positionIdByCode } from './db';
import { newSession, signInAs } from './session';

test.afterAll(async () => {
  await closeOrgDb();
});

/**
 * A structure change through the screens: one person proposes a new title for a seat, it waits for
 * approval and the seat is unchanged; a second person approves and the seat shows the new title
 * with the old one kept in its history.
 */
test('structure change: proposed by one person, approved by another', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await signInAs(context, baseURL!, 'Priya Demo-Proposer', ['hr_admin']);
  const approver = await newSession(browser, baseURL!, 'Sanjay Demo-Approver', ['hr_admin']);
  const seat = await positionIdByCode('POS-0007');

  await page.goto(`/staff/organisation/positions/${seat}`);
  await expect(page.getByRole('heading', { name: 'Design Engineer' })).toBeVisible();
  await page.getByRole('button', { name: 'Propose change' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Title').fill('Senior Design Engineer II');
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(page.getByText('Sent for approval').first()).toBeVisible();

  // Nothing has changed yet; the proposer sees why they cannot approve.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Design Engineer', exact: true })).toBeVisible();
  await expect(
    page.getByText('You made this change. A second person has to approve it.'),
  ).toBeVisible();

  // The second person approves it from the changes list.
  await approver.page.goto('/staff/organisation/changes');
  await approver.page.getByRole('row', { name: /Senior Design Engineer II/ }).click();
  await approver.page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(approver.page.getByText('Approved').first()).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Senior Design Engineer II' })).toBeVisible();
  await page.getByRole('tab', { name: 'History' }).click();
  await expect(page.getByText('Design Engineer').first()).toBeVisible();
  await approver.context.close();
});
