import { expect, test } from '../auth/fixtures';
import { APPROVER_STATE, MAKER_STATE } from './env';
import { closeCompDb, personIdBySeat, query } from './db';
import { pickOption, sessionFrom } from './support';

/*
 * The main story, with two people: HR designs a structure, the validator blocks one that breaks
 * the wage rule with a clear reason, it is fixed and submitted, a second person approves, it is
 * mapped to a grade, an invented employee is assigned pay, a second person approves, and the Pay
 * tab shows a masked amount with its place in the band. A reveal with a reason is logged.
 */

test.afterAll(async () => {
  await closeCompDb();
});

const ANNUAL = '1650000'; // ₹16,50,000 a year (invented), inside the L6 band

test('design, validate, approve, map, assign pay, approve, reveal', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(420_000);
  const maker = await sessionFrom(browser, baseURL!, MAKER_STATE);
  const approver = await sessionFrom(browser, baseURL!, APPROVER_STATE);
  const hr = maker.page;
  const second = approver.page;

  // 1. A new structure and its first version.
  await hr.goto('/staff/compensation/structures');
  await hr.getByRole('button', { name: 'New structure' }).click();
  await hr.getByLabel('Code').fill('E2EFLOW');
  await hr.getByLabel('Name').fill('E2E flow structure');
  await hr.getByRole('button', { name: 'Create', exact: true }).click();
  await hr.getByRole('button', { name: 'Design first version' }).click();
  await expect(hr).toHaveURL(/\/versions\//);

  // 2. Components from the library, a heavy allowance and a small basic.
  for (const name of [
    'Basic',
    'House rent allowance',
    'Conveyance allowance',
    'Mobile allowance',
    'Special allowance',
  ]) {
    await pickOption(hr, 'Add a component', name);
    await expect(hr.getByTestId('designer-components')).toContainText(name);
  }
  await hr
    .getByRole('textbox', { name: 'Formula of Basic' })
    .fill('round_rupee(annual_pay * 10% / 12)');
  await hr
    .getByRole('textbox', { name: 'Formula of House rent allowance' })
    .fill('round_rupee(annual_pay * 60% / 12)');
  await hr.getByRole('combobox', { name: 'Grades it serves' }).click();
  await hr.getByRole('option', { name: 'L6' }).click();
  await hr.keyboard.press('Escape');

  // 3. The validator says which components and by how much; submitting is refused.
  const findings = hr.getByTestId('report-findings');
  await expect(findings).toBeVisible();
  await expect(hr.getByTestId('finding-text').first()).toContainText('above the allowed');
  await expect(hr.getByTestId('finding-components').first()).toContainText('House rent allowance');
  await hr.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(hr.getByText('Not submitted: the structure is not valid')).toBeVisible();
  await expect(hr).toHaveURL(/\/versions\//);
  const stillDraft = await query<{ status: string }>(
    `select v.status from salary_structure_versions v join salary_structures s on s.id = v.structure_id where s.code = 'E2EFLOW'`,
  );
  expect(stillDraft.map((r) => r.status)).toEqual(['draft']);

  // 4. Fix it and submit.
  await hr
    .getByRole('textbox', { name: 'Formula of Basic' })
    .fill('round_rupee(annual_pay * 50% / 12)');
  await hr
    .getByRole('textbox', { name: 'Formula of House rent allowance' })
    .fill('round_rupee(basic * 40%)');
  await expect(hr.getByTestId('validation-report')).toContainText('Valid');
  await hr.getByRole('button', { name: 'Submit for approval' }).click();
  await expect(hr).toHaveURL(/\/staff\/compensation\/structures\/[0-9a-f-]+$/);
  const structurePath = new URL(hr.url()).pathname;
  const version1 = hr.getByTestId('version-1');
  await expect(version1).toContainText('Waiting for approval');
  // The maker cannot approve their own structure.
  await expect(version1.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await expect(version1).toContainText('You made this change');

  // 5. A second person approves.
  await second.goto(structurePath);
  await second.getByTestId('version-1').getByRole('button', { name: 'Approve' }).click();
  await expect(second.getByTestId('version-1')).toContainText('Approved');

  // 6. Map it to grade L6 (from today); the second person approves that too.
  await hr.goto(structurePath);
  await pickOption(hr, 'Grade', 'L6');
  await hr.getByRole('button', { name: 'Propose mapping' }).click();
  await expect(hr.getByTestId('grade-maps')).toContainText('L6');
  await second.goto(structurePath);
  await second.getByTestId('grade-maps').getByRole('button', { name: 'Approve' }).click();
  await expect(second.getByTestId('grade-maps')).toContainText('Approved');

  // 7. An employee without pay is assigned pay on the grade's default structure.
  const neha = await personIdBySeat('POS-0012');
  await hr.goto(`/staff/people/${neha}`);
  await hr.getByRole('tab', { name: 'Pay', exact: true }).click();
  await hr.getByRole('button', { name: 'Assign pay' }).click();
  const dialog = hr.getByRole('dialog');
  await dialog.getByLabel('Annual pay', { exact: true }).last().fill(ANNUAL);
  await dialog.getByRole('button', { name: 'Send for approval' }).click();
  await expect(hr.getByText('Sent for approval').first()).toBeVisible();
  await expect(hr.getByText(/waiting for approval/i).first()).toBeVisible();

  // 8. A second person approves the pay.
  await second.goto(`/staff/people/${neha}`);
  await second.getByRole('tab', { name: 'Pay', exact: true }).click();
  const approveButton = second.getByRole('button', { name: 'Approve', exact: true });
  await expect(approveButton).toBeVisible();
  const decided = second.waitForResponse((r) => r.url().includes('approvals.request.approve'));
  await approveButton.click();
  expect((await decided).status()).toBe(200);
  await expect(second.getByTestId('pay-amount')).toHaveText('••••••');

  // 9. The Pay tab shows a masked amount with its place in the band; the figure is nowhere in the page.
  await hr.goto(`/staff/people/${neha}`);
  await hr.getByRole('tab', { name: 'Pay', exact: true }).click();
  await expect(hr.getByTestId('pay-amount')).toHaveText('••••••');
  await expect(hr.getByTestId('band-place').first()).toHaveAttribute('data-state', 'within');
  await expect(hr.locator('body')).not.toContainText('16,50,000');
  await expect(hr.getByText('E2E flow structure')).toBeVisible();

  // 10. A reveal asks for a reason, shows the amount and is logged without it.
  await hr
    .getByRole('button', { name: /^Reveal/ })
    .first()
    .click();
  const reveal = hr.getByRole('dialog');
  await reveal.getByRole('button', { name: 'Reveal', exact: true }).click();
  await expect(reveal.getByText(/at least/i)).toBeVisible();
  await reveal.getByLabel('Reason').fill('Checking the pay against the offer letter');
  await reveal.getByRole('button', { name: 'Reveal', exact: true }).click();
  await expect(reveal.getByTestId('revealed-value')).toContainText('₹16,50,000');
  const logged = await query<{ metadata: Record<string, unknown> }>(
    `select metadata from audit_log where action = 'reveal' and entity_type = 'compensation.pay' order by seq desc limit 1`,
  );
  expect(logged[0]!.metadata).toMatchObject({
    kind: 'salary',
    reason: 'Checking the pay against the offer letter',
  });
  expect(JSON.stringify(logged[0])).not.toContain('1650000');

  await maker.context.close();
  await approver.context.close();
});
