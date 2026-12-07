import { expect, expectNoAxeViolations, settle, test } from '../auth/fixtures';
import { newSession } from '../org/session';
import { callApi, pickDate, waitUntilOpaque, workbook, XLSX_TYPE } from './helpers';

/*
 * The main flow of the rules studio, with two people: a professional-tax slab table for Karnataka
 * is uploaded from Excel as a new effective-dated version, a second person approves it, and
 * reading the pack before and after the change date shows the old and the new slabs. The person
 * who made the change cannot approve it.
 */
test('slab table from Excel, approved by a second person', async ({ browser, baseURL }) => {
  test.setTimeout(240_000);
  const maker = await newSession(browser, baseURL!, 'Vikram Demo-Uploader', ['payroll']);
  const approver = await newSession(browser, baseURL!, 'Kavita Demo-Approver', ['hr_admin']);
  try {
    const page = maker.page;

    // --- the pack, as it is now
    await page.goto('/staff/settings/rules/professional_tax?asOf=2030-03-31&state=KA');
    await expect(page.getByRole('heading', { name: 'Professional tax', level: 1 })).toBeVisible();
    await page.getByRole('link', { name: 'Upload a table' }).click();
    await expect(page.getByRole('heading', { name: 'Which table, and from when' })).toBeVisible();

    // --- choose the table and the date
    await pickDate(page, page.getByLabel('Takes effect on'), '2030-04-01');
    await page.getByRole('button', { name: 'Continue' }).click();

    // --- a sheet with problems is reported row by row, and nothing is stored
    const headers = ['Up to (₹)', 'Amount (₹)', 'Month overrides'];
    const bad = await workbook(headers, [
      [7500, 0],
      [5000, 'abc'],
      [undefined, 200, '13=300'],
    ]);
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'ka-bad.xlsx', mimeType: XLSX_TYPE, buffer: bad });
    await expect(page.getByText('Fix these first, then upload again')).toBeVisible();
    await expect(page.getByText('Row 3, column value').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create the draft' })).toBeDisabled();
    // The step is still fading in for a moment: measure contrast only once it is fully opaque.
    await waitUntilOpaque(page.getByText('Fix these first, then upload again'));
    await expectNoAxeViolations(page, 'upload errors');

    // --- a clean sheet: rupees on the sheet
    await page.getByRole('button', { name: 'Back' }).click();
    const clean = await workbook(headers, [
      [7500, 0],
      ['12345.67', '175.5'],
      [undefined, 210, '2=310.50'],
    ]);
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'ka-pt-2027.xlsx', mimeType: XLSX_TYPE, buffer: clean });
    await expect(page.getByText('The sheet is clean')).toBeVisible();
    await expect(page.getByText('₹12,345.67').first()).toBeVisible();
    await page.getByRole('button', { name: 'Create the draft' }).click();

    // --- the draft: exactly what changes, then submit
    await expect(page.getByText('What approving this does')).toBeVisible();
    await expect(page.getByTestId('after-slabs_general')).toContainText('₹12,345.67');
    await expect(page.getByTestId('before-slabs_general')).not.toContainText('₹12,345.67');
    const versionUrl = page.url();
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByText('Waiting for approval').first()).toBeVisible();

    // --- the maker cannot approve: no button, and the server refuses a direct call
    await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
    await expect(page.getByText(/second person has to approve/i).first()).toBeVisible();
    const versionId = versionUrl.split('/').pop()!;
    const detail = (await callApi(page, 'rules.versions.get', { id: versionId }).catch(
      () => null,
    )) as unknown;
    void detail;
    const requestId = await page.evaluate(async (id) => {
      const r = await fetch(
        `/api/trpc/rules.versions.get?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: { id } }))}`,
      );
      return ((await r.json()) as { result: { data: { request: { id: string } } } }[])[0]!.result
        .data.request.id;
    }, versionId);
    const attempt = await callApi(page, 'approvals.request.approve', { id: requestId });
    expect(attempt.status).toBeGreaterThanOrEqual(400);

    // --- the second person approves, seeing before and after
    const second = approver.page;
    await second.goto('/staff/settings/rules/changes');
    await expect(second.getByText('Karnataka').locator('visible=true').first()).toBeVisible();
    await second.goto(versionUrl);
    await expect(second.getByTestId('before-slabs_general')).toBeVisible();
    await expect(second.getByTestId('after-slabs_general')).toContainText('₹12,345.67');
    await second.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(second.getByText('Waiting for approval')).toHaveCount(0, { timeout: 30_000 });

    // --- the pack before and after the date shows the old and the new slabs
    await second.goto('/staff/settings/rules/professional_tax?asOf=2030-03-31&state=KA');
    await expect(
      second
        .getByRole('heading', {
          name: 'Slab table: general'.replace('Slab table: ', ''),
          exact: false,
        })
        .first(),
    ).toBeVisible({ timeout: 45_000 });
    await expect(second.getByText('₹12,345.67')).toHaveCount(0, { timeout: 45_000 });
    await second.goto('/staff/settings/rules/professional_tax?asOf=2030-04-01&state=KA');
    await expect(second.getByText('₹12,345.67').first()).toBeVisible({ timeout: 45_000 });
    await expect(second.getByText(/Feb ₹310\.50/).first()).toBeVisible({ timeout: 45_000 });
    await settle(second);
    await expectNoAxeViolations(second, 'pack after approval');
  } finally {
    await maker.context.close();
    await approver.context.close();
  }
});
