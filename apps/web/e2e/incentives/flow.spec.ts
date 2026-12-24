import { expect, test } from '@playwright/test';
import { alertOf } from '../auth/fixtures';
import { APPROVER_STATE, ASHA_STATE, MAKER_STATE, STORY, VERIFIER_STATE } from './env';
import { open, session } from './helpers';
import { closeIncentivesDb, readIds } from './support';

/*
 * The story of the brief, told on screen with different people. One person computes September's cycle and
 * sends it for verification; a second, from payroll, verifies it; the person who computed it cannot approve
 * it (a message says why); a third approves. The cycle is then approved for payment through payroll, and
 * Asha sees her own statement of the paid August cycle with her working, never Bala's. Everything is done
 * on screen, never through the services.
 */
test.afterAll(async () => {
  await closeIncentivesDb();
});

const PHONE = { width: 360, height: 780 };

test('computed, verified by a second person, approved by a third, and visible to the employee', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(300_000);
  const ids = readIds();
  const path = `/staff/incentives/cycles/${ids.septemberCycle}`;
  const maker = await session(browser, baseURL!, MAKER_STATE);

  await test.step('the maker computes the cycle and sees each person’s amount and working', async () => {
    await open(maker.page, path);
    await expect(maker.page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'draft');
    await maker.page.getByTestId('compute-cycle').click();
    await expect(maker.page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'computed');
    await expect(
      maker.page.getByText(STORY.september.ashaPaise).locator('visible=true').first(),
    ).toBeVisible();
    await expect(
      maker.page.getByText(STORY.september.balaPaise).locator('visible=true').first(),
    ).toBeVisible();
    await expect(maker.page.getByTestId('cycle-total')).toHaveText('₹10,000.00');
    await maker.page
      .locator('[data-testid="cycle-person"]:visible', { hasText: 'Asha Pillai' })
      .first()
      .click();
    await expect(maker.page.getByTestId('working')).toContainText('units at ₹1,000.00 each');
    await maker.page.keyboard.press('Escape');
  });

  await test.step('the maker sends it for verification and cannot verify it', async () => {
    const failures: string[] = [];
    maker.page.on('response', async (response) => {
      if (response.url().includes('/api/trpc') && response.status() >= 400)
        failures.push(
          `${response.status()} ${(await response.text().catch(() => '')).slice(0, 600)}`,
        );
    });
    await maker.page.getByTestId('send-cycle').click();
    // Either the cycle shows it is waiting, or the page says why not.
    await expect
      .poll(async () =>
        (await maker.page.getByText('Waiting for verification').first().isVisible())
          ? 'waiting'
          : `not yet: ${(await alertOf(maker.page).allInnerTexts()).join(' | ')} :: ${failures.join(' || ')}`,
      )
      .toBe('waiting');
    await expect(maker.page.getByTestId('verify-cycle')).toHaveCount(0);
  });

  await test.step('a person from payroll verifies it', async () => {
    const verifier = await session(browser, baseURL!, VERIFIER_STATE);
    await open(verifier.page, path);
    await expect(verifier.page.getByTestId('cycle-status')).toHaveAttribute(
      'data-status',
      'computed',
    );
    await expect(verifier.page.getByTestId('compute-cycle')).toHaveCount(0);
    await verifier.page.getByTestId('verify-cycle').click();
    await expect(verifier.page.getByTestId('cycle-status')).toHaveAttribute(
      'data-status',
      'verified',
    );
    await expect(verifier.page.getByTestId('approve-cycle')).toHaveCount(0);
    await verifier.context.close();
  });

  await test.step('the person who computed it cannot approve it', async () => {
    await open(maker.page, path);
    await expect(maker.page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'verified');
    await maker.page.getByTestId('approve-cycle').click();
    await expect(
      maker.page.getByText(
        'You took an earlier step of this cycle, so someone else has to approve it.',
      ),
    ).toBeVisible();
    await expect(maker.page.getByTestId('cycle-status')).toHaveAttribute('data-status', 'verified');
  });

  await test.step('a third person approves it, and it goes to payroll', async () => {
    const approver = await session(browser, baseURL!, APPROVER_STATE);
    await open(approver.page, path);
    await approver.page.getByTestId('approve-cycle').click();
    await expect(approver.page.getByTestId('cycle-status')).toHaveAttribute(
      'data-status',
      'approved',
    );
    await expect(approver.page.getByText('Approved for payment').first()).toBeVisible();
    await expect(
      approver.page.getByText('It is paid as an earning in the next regular payroll run'),
    ).toBeVisible();
    await approver.context.close();
  });

  await maker.context.close();

  await test.step('Asha sees her own statement on her phone, with her working and nobody else’s', async () => {
    const asha = await session(browser, baseURL!, ASHA_STATE, PHONE);
    await open(asha.page, '/staff/me/incentives');
    // August (paid) and September (approved, not yet paid).
    await expect(asha.page.locator('[data-testid="statement-row"]:visible')).toHaveCount(2);
    await open(asha.page, `/staff/me/incentives/${ids.septemberCycle}`);
    await expect(asha.page.getByTestId('statement-amount')).toHaveText(STORY.september.ashaPaise);
    await expect(asha.page.getByText('Approved, not yet paid').first()).toBeVisible();
    await expect(asha.page.getByTestId('statement-working')).toContainText(
      '4 units at ₹1,000.00 each',
    );
    await expect(asha.page.locator('body')).not.toContainText(STORY.september.balaPaise);
    await asha.context.close();
  });
});
