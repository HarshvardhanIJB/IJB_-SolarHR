import type { Page } from '@playwright/test';
import { expect, expectNoAxeViolations, settle, test } from '../auth/fixtures';
import { newSession } from '../org/session';
import { pickDate } from './helpers';

/*
 * Sign-off with two people. One makes a draft that changes a Maharashtra LWF value, and so may
 * verify nothing on that version; a second approves it, then walks through the fields one at a
 * time. The version becomes verified only when every field is, and the packs list follows.
 */

const progress = (page: Page) => page.getByText(/\d+ of \d+ verified/).first();
const fieldCode = async (page: Page) =>
  (await page.locator('header p.font-mono').first().textContent()) ?? '';

/** Skips round the whole queue of somebody who may verify none of it; returns the field codes. */
async function refusedFields(page: Page): Promise<string[]> {
  const refused: string[] = [];
  for (let guard = 0; guard < 20; guard++) {
    const verify = page.getByRole('button', { name: 'Verify', exact: true });
    await expect(verify).toBeVisible();
    const code = await fieldCode(page);
    if (refused.includes(code)) break;
    refused.push(code);
    await expect(page.getByText('Someone else has to verify this one')).toBeVisible();
    await expect(page.getByLabel('What you checked')).toBeDisabled();
    await expect(verify).toBeDisabled();
    await page.getByRole('button', { name: 'Skip', exact: true }).click();
  }
  return refused;
}

/** Verifies every field but `leave`, which stays the only one open. */
async function verifyAllBut(page: Page, leave: string): Promise<void> {
  for (let guard = 0; guard < 20; guard++) {
    const verify = page.getByRole('button', { name: 'Verify', exact: true });
    await expect(verify).toBeVisible();
    const code = await fieldCode(page);
    const before = (await progress(page).textContent()) ?? '';
    if (code === leave) {
      if (/6 of 7 verified/.test(before)) return;
      await page.getByRole('button', { name: 'Skip', exact: true }).click();
      continue;
    }
    await page.getByLabel('What you checked').fill(`Checked ${code} against the source`);
    await page.keyboard.press('ControlOrMeta+Enter');
    await expect(progress(page)).not.toHaveText(before);
  }
}

test('sign-off: the person who changed a value cannot verify it; the version is verified when every field is', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const editor = await newSession(browser, baseURL!, 'Asha Demo-Editor', ['hr_admin']);
  const reviewer = await newSession(browser, baseURL!, 'Bharat Demo-Reviewer', ['hr_admin']);
  try {
    const page = editor.page;
    // --- the editor changes the employee contribution from a new date
    await page.goto('/staff/settings/rules/lwf?asOf=2030-02-01&state=MH');
    await expect(
      page.getByRole('heading', { name: 'Labour welfare fund', level: 1 }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Change a value' }).click();
    await pickDate(page, page.getByRole('dialog').getByLabel('Takes effect on'), '2030-07-01');
    await page.getByRole('button', { name: 'Start the draft' }).click();
    await expect(page.getByRole('heading', { name: 'What will change' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Employee contribution per deduction' }).fill('30');
    await page.getByRole('button', { name: 'Submit for approval' }).click();
    await expect(page.getByText('Waiting for approval').first()).toBeVisible();
    // The page is still the edit form for a moment after submitting: take the id from its address.
    const versionId = /versions\/([0-9a-f-]{36})/.exec(page.url())![1]!;
    const versionUrl = `/staff/settings/rules/versions/${versionId}`;

    // --- a second person approves
    await reviewer.page.goto(versionUrl);
    await expect(reviewer.page.getByTestId('after-employee_amount')).toContainText('₹30');
    await reviewer.page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(reviewer.page.getByText('Waiting for approval')).toHaveCount(0, {
      timeout: 60_000,
    });
    await expect(reviewer.page.getByText('Approved by').first()).toBeVisible();

    // --- the editor made the version, so may verify none of it, the unchanged values included
    await page.goto(`/staff/settings/rules/versions/${versionId}/signoff`);
    await expect(page.getByRole('heading', { name: 'Sign off', level: 1 })).toBeVisible();
    await settle(page);
    await expectNoAxeViolations(page, 'signoff walk');
    const refused = await refusedFields(page);
    expect(refused).toHaveLength(7);
    expect(refused).toContain('employee_amount');
    await expect(page.getByText(/0 of 7 verified/)).toBeVisible();

    // --- the second person verifies all but the changed value
    await reviewer.page.goto(`/staff/settings/rules/versions/${versionId}/signoff`);
    await verifyAllBut(reviewer.page, 'employee_amount');
    await expect(reviewer.page.getByText(/6 of 7 verified/)).toBeVisible();

    // --- the changed value is not verified yet, so the version is not verified and the pack says so
    await page.goto('/staff/settings/rules?asOf=2030-08-01&state=MH');
    const row = page.getByRole('row', { name: /Labour welfare fund/ });
    await expect(row.getByText('Unverified')).toBeVisible();

    // --- then the changed value too: now the whole version is verified
    await reviewer.page.goto(`/staff/settings/rules/versions/${versionId}/signoff`);
    await expect(
      reviewer.page
        .getByRole('heading', { name: 'employee_amount' })
        .or(reviewer.page.getByText('employee_amount').first()),
    ).toBeVisible();
    await reviewer.page.getByLabel('What you checked').fill('Matches the notification');
    await reviewer.page.keyboard.press('ControlOrMeta+Enter');
    await expect(
      reviewer.page.getByRole('heading', { name: 'Every value is verified' }),
    ).toBeVisible();

    await page.goto('/staff/settings/rules?asOf=2030-08-01&state=MH');
    await expect(
      page.getByRole('row', { name: /Labour welfare fund/ }).getByText('Verified'),
    ).toBeVisible({ timeout: 45_000 });
    await page.goto(`/staff/settings/rules/versions/${versionId}`);
    await expect(page.getByText('Verified', { exact: true }).first()).toBeVisible({
      timeout: 45_000,
    });
  } finally {
    await editor.context.close();
    await reviewer.context.close();
  }
});
