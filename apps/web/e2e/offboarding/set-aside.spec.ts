import type { Browser, Page } from '@playwright/test';
import { decideExit, raiseExit, resign } from '@solarhr/module-offboarding';
import { expect, expectNoAxeViolations, test } from '../auth/fixtures';
import { ready } from '../hiring/session';
import {
  OFF_APPROVER_STATE,
  OFF_ASIDE_STATE,
  OFF_ENDED_STATE,
  OFF_HR_STATE,
  OFF_MANAGER_STATE,
  OFF_PEOPLE,
  addDays,
  dayFirst,
} from './env';
import { check, openAs, sessionOf, tabTo, THEMES } from './screens.shared';
import { actorById, as, closeOffDb, query, readEnv, today } from './support';

/*
 * A resignation received while a request its person cannot see waits for approval, as each of the
 * three sees it. The person and the manager see an ordinary resignation. HR is told on Home, finds
 * the request set aside with a link to the resignation, and cannot approve the resignation until
 * the request is withdrawn, with a reason, and someone other than who withdrew it approves. In the
 * other stories HR does not approve the resignation and takes the request up again, and HR closes a
 * resignation left sent back. Withdraw, resume and close are done by keyboard. HR's screens are pictured at 1440 and
 * 360 px, light and dark, at the moment the story reaches them. Nothing is left waiting at the end.
 */

test.describe.configure({ mode: 'serial' });
test.setTimeout(240_000);
test.afterAll(closeOffDb);

const HIDDEN = /terminat|set aside/i;
const WHY = 'Looked at again with the manager (invented).';
const exitUrl = (id: string) => `/staff/people/exits/${id}`;

/** Gives the reason an action asks for, and confirms it, by keyboard alone. */
async function confirmByKeyboard(page: Page, confirm: string, name: string) {
  const dialog = page.getByRole('dialog');
  const reason = dialog.getByLabel('Reason');
  await tabTo(page, reason);
  await page.keyboard.type(WHY);
  await ready(page);
  await expectNoAxeViolations(page, name);
  await tabTo(page, dialog.getByRole('button', { name: confirm, exact: true }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

/** The two cases of a person: HR's hidden termination and their own resignation. */
async function casesOf(personId: string) {
  const rows = await query<{ id: string; reason: string; stage: string }>(
    `select id, reason, stage from exit_cases where person_id = $1`,
    [personId],
  );
  return {
    termination: rows.find((r) => r.reason === 'termination')!,
    resignation: rows.find((r) => r.reason === 'resignation')!,
  };
}

/** HR records a termination, far enough ahead that no release from notice is needed. */
async function terminate(personId: string) {
  const hr = await actorById(readEnv().users.hr);
  await as(hr, (s) =>
    raiseExit(s, {
      personId,
      reason: 'termination',
      noticeStart: today(),
      lastDay: addDays(today(), 120),
      release: 'none',
      note: 'Grounds recorded for HR only (invented).',
    }),
  );
}

/** One HR screen at both widths in both themes, each in a session of its own. */
async function pictures(
  browser: Browser,
  baseURL: string,
  name: string,
  url: string,
  expected: (page: Page) => Promise<void>,
) {
  for (const [suffix, viewport] of [
    ['', { width: 1440, height: 900 }],
    ['-phone', { width: 360, height: 780 }],
  ] as const) {
    for (const theme of THEMES) {
      const { context, page } = await sessionOf(
        browser,
        baseURL,
        viewport,
        theme,
        OFF_HR_STATE,
        viewport.width < 500,
      );
      try {
        await page.goto(url);
        await expected(page);
        await check(page, `${name}${suffix}`, theme);
      } finally {
        await context.close();
      }
    }
  }
}

test('the person resigns beside a request they cannot see: an ordinary resignation', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  await terminate(env.persons.aside);
  const page = await openAs(browser, baseURL!, OFF_ASIDE_STATE);
  await page.goto('/staff/me/exit');
  await page.getByTestId('resign-note').fill('Returning to my home town.');
  await page.getByTestId('resign-send').click();
  await expect(page.getByTestId('my-exit')).toBeVisible();
  const main = page.getByRole('main');
  await expect(main).toContainText('Waiting for approval');
  await expect(main).toContainText('Manager accepts');
  await expect(main).not.toContainText(HIDDEN);
  await ready(page);
  await expectNoAxeViolations(page, 'my exit beside a set-aside request');
  await page.context().close();
  const cases = await casesOf(env.persons.aside);
  expect(cases.termination.stage).toBe('set_aside');
  expect(cases.resignation.stage).toBe('pending');
});

test('the manager’s task is an ordinary one, and is accepted as usual', async ({
  browser,
  baseURL,
}) => {
  const { resignation } = await casesOf(readEnv().persons.aside);
  const page = await openAs(browser, baseURL!, OFF_MANAGER_STATE);
  await page.goto('/staff/approvals');
  await expect(page.getByTestId('inbox-row').filter({ hasText: OFF_PEOPLE.aside })).toHaveCount(1);
  await expect(page.getByTestId('inbox-open-offboarding.termination')).toHaveCount(0);
  await page.goto(exitUrl(resignation.id));
  const decide = page.getByTestId('decide');
  await expect(decide).toContainText('Manager accepts');
  await expect(page.getByTestId('set-aside')).toHaveCount(0);
  await expect(page.getByTestId('held-by')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(HIDDEN);
  await ready(page);
  await expectNoAxeViolations(page, 'manager’s resignation beside a set-aside request');
  await decide.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByTestId('decide')).toHaveCount(0);
  await expect(page.getByRole('main')).not.toContainText(HIDDEN);
  await page.context().close();
});

test('HR is told on Home and finds the request set aside, with the resignation', async ({
  browser,
  baseURL,
}) => {
  const { termination, resignation } = await casesOf(readEnv().persons.aside);
  const page = await openAs(browser, baseURL!, OFF_HR_STATE);
  await page.goto('/staff');
  const need = page.getByTestId('need-exit_set_aside');
  await expect(need).toContainText('1 resignation received while another request is pending');
  await ready(page);
  await expectNoAxeViolations(page, 'Home with a set-aside request');
  await need.click();
  await page
    .getByTestId('exit-row')
    .filter({ hasText: OFF_PEOPLE.aside })
    .filter({ hasText: 'Set aside' })
    .getByRole('link', { name: OFF_PEOPLE.aside })
    .click();
  await expect(page).toHaveURL(new RegExp(`${termination.id}$`));
  const banner = page.getByTestId('set-aside');
  await expect(banner).toContainText(`Set aside: the person resigned on ${dayFirst(today())}`);
  await expect(banner).toContainText('Nothing here moves while the resignation stands.');
  await expect(banner.getByRole('link', { name: 'Open the resignation' })).toHaveAttribute(
    'href',
    exitUrl(resignation.id),
  );
  await expect(banner.getByRole('button', { name: 'Take up again' })).toHaveCount(0);
  await expect(page.getByTestId('decide')).toHaveCount(0);
  await page.context().close();
  await pictures(browser, baseURL!, 'aside-request', exitUrl(termination.id), async (p) => {
    await expect(p.getByTestId('set-aside')).toBeVisible();
    await expect(p.getByTestId('trail')).toContainText('Set aside: the person resigned');
  });
});

test('HR cannot approve the resignation while the request is set aside', async ({
  browser,
  baseURL,
}) => {
  const { termination, resignation } = await casesOf(readEnv().persons.aside);
  await pictures(browser, baseURL!, 'aside-resignation', exitUrl(resignation.id), async (p) => {
    await expect(p.getByTestId('held-by')).toContainText(
      'This resignation cannot be approved while this request is set aside: withdraw it first.',
    );
    await expect(p.getByTestId('decide')).toContainText('HR approves');
  });
  const page = await openAs(browser, baseURL!, OFF_HR_STATE);
  await page.goto(exitUrl(resignation.id));
  await expect(
    page.getByTestId('held-by').getByRole('link', { name: 'Open the request: Termination' }),
  ).toHaveAttribute('href', exitUrl(termination.id));
  await page.getByTestId('approve-exit').click();
  await expect(
    page.getByText(
      'This resignation cannot be approved while a request about this person is set aside',
    ),
  ).toBeVisible();
  await expect(page.getByTestId('decide')).toBeVisible();
  await page.context().close();
  expect((await casesOf(readEnv().persons.aside)).resignation.stage).toBe('pending');
});

test('HR withdraws the set-aside request with a reason, and someone else approves', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const { termination, resignation } = await casesOf(env.persons.aside);
  const page = await openAs(browser, baseURL!, OFF_HR_STATE);
  await page.goto(exitUrl(resignation.id));
  const link = page
    .getByTestId('held-by')
    .getByRole('link', { name: 'Open the request: Termination' });
  await tabTo(page, link);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`${termination.id}$`));
  await tabTo(
    page,
    page.getByTestId('set-aside').getByRole('button', { name: 'Withdraw the request' }),
  );
  await page.keyboard.press('Enter');
  await confirmByKeyboard(page, 'Withdraw the request', 'withdrawing a set-aside request');
  await expect(page.getByTestId('set-aside')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('Withdrawn');

  // Whoever ended the request does not also let the person go.
  await page.goto(exitUrl(resignation.id));
  await expect(page.getByTestId('held-by')).toHaveCount(0);
  await page.getByTestId('approve-exit').click();
  await expect(
    page.getByText('You withdrew the request that was set aside for this resignation'),
  ).toBeVisible();
  await expect(page.getByTestId('decide')).toBeVisible();
  await page.context().close();

  const approver = await openAs(browser, baseURL!, OFF_APPROVER_STATE);
  await approver.goto(exitUrl(resignation.id));
  await approver.getByTestId('approve-exit').click();
  await expect(approver.getByTestId('decide')).toHaveCount(0);
  await expect(approver.getByRole('main')).toContainText('Serving notice');
  await approver.context().close();

  const person = await openAs(browser, baseURL!, OFF_ASIDE_STATE);
  await person.goto('/staff/me/exit');
  await expect(person.getByTestId('my-exit')).toBeVisible();
  await expect(person.getByRole('main')).toContainText('Serving notice');
  await expect(person.getByRole('main')).not.toContainText(HIDDEN);
  await person.context().close();
});

test('HR does not approve the other resignation, and is told the request can be taken up', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  await terminate(env.persons.ended);
  const person = await actorById(env.users.ended);
  const raised = await as(person, (s) => resign(s, {}));
  await as(await actorById(env.users.manager), (s) =>
    decideExit(s, { caseId: raised.id, action: 'approve' }),
  );
  const { termination } = await casesOf(env.persons.ended);

  const page = await openAs(browser, baseURL!, OFF_HR_STATE);
  await page.goto(exitUrl(raised.id));
  // Not approving needs a comment.
  const decide = page.getByTestId('decide');
  await decide.getByLabel('Comment').fill('The handover is not arranged (invented).');
  await decide.getByRole('button', { name: 'Do not approve' }).click();
  await expect(page.getByTestId('decide')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('Not approved');
  await page.goto('/staff');
  await expect(page.getByTestId('need-exit_set_aside_ended')).toContainText(
    '1 set-aside request to take up or withdraw: the resignation no longer stands',
  );
  await page.context().close();
  await pictures(browser, baseURL!, 'aside-ended', exitUrl(termination.id), async (p) => {
    await expect(p.getByTestId('set-aside')).toContainText('The resignation no longer stands.');
    await expect(p.getByRole('button', { name: 'Take up again' })).toBeVisible();
  });
});

test('HR takes the request up again by keyboard, and it waits for approval once more', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  const { termination } = await casesOf(env.persons.ended);
  const page = await openAs(browser, baseURL!, OFF_HR_STATE);
  await page.goto(exitUrl(termination.id));
  await tabTo(page, page.getByRole('button', { name: 'Take up again' }));
  await page.keyboard.press('Enter');
  // The last working day is shown to be confirmed, and why is asked.
  await expect(page.getByTestId('resume-last-day')).toBeVisible();
  await confirmByKeyboard(page, 'Take up again', 'taking a request up again');
  await expect(page.getByText('Sent for approval again')).toBeVisible();
  await expect(page.getByTestId('set-aside')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('Waiting for approval');
  expect((await casesOf(env.persons.ended)).termination.stage).toBe('pending');
  // Its raiser takes it back, so nothing of this story is left waiting.
  await tabTo(page, page.getByRole('button', { name: 'Withdraw', exact: true }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toContainText('Withdrawn');
  await page.context().close();

  const person = await openAs(browser, baseURL!, OFF_ENDED_STATE);
  await person.goto('/staff/me/exit');
  await expect(person.getByTestId('resign')).toBeVisible();
  await expect(person.getByRole('main')).not.toContainText(HIDDEN);
  await person.context().close();
});

test('HR closes a resignation left sent back, and can then take the request up', async ({
  browser,
  baseURL,
}) => {
  const env = readEnv();
  await terminate(env.persons.ended);
  const actor = await actorById(env.users.ended);
  const raised = await as(actor, (s) => resign(s, {}));
  await as(await actorById(env.users.manager), (s) =>
    decideExit(s, { caseId: raised.id, action: 'send_back', comment: 'Name the handover' }),
  );
  const cases = await query<{ id: string }>(
    `select id from exit_cases where person_id = $1 and stage = 'set_aside'`,
    [env.persons.ended],
  );

  const page = await openAs(browser, baseURL!, OFF_HR_STATE);
  await page.goto(exitUrl(raised.id));
  await tabTo(page, page.getByRole('button', { name: 'Close this resignation' }));
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await tabTo(page, dialog.getByLabel('Reason for the person'));
  await page.keyboard.type(WHY);
  await ready(page);
  await expectNoAxeViolations(page, 'closing a sent-back resignation');
  await tabTo(page, dialog.getByRole('button', { name: 'Close this resignation' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText('Withdrawn');
  await expect(page.getByTestId('close-sent-back')).toHaveCount(0);
  await page.goto(exitUrl(cases[0]!.id));
  await expect(page.getByTestId('set-aside')).toContainText('The resignation no longer stands.');
  await expect(page.getByRole('button', { name: 'Take up again' })).toBeVisible();
  // End it here, so nothing of this story is left waiting.
  await page.getByRole('button', { name: 'Withdraw the request' }).click();
  await page.getByRole('dialog').getByLabel('Reason').fill(WHY);
  await page.getByRole('dialog').getByRole('button', { name: 'Withdraw the request' }).click();
  await expect(page.getByTestId('set-aside')).toHaveCount(0);
  await page.context().close();

  const person = await openAs(browser, baseURL!, OFF_ENDED_STATE);
  await person.goto('/staff/me/exit');
  await expect(person.getByTestId('resign')).toBeVisible();
  // One entry for it, HR's, with the reason.
  const closed = person.getByTestId('exit-history').filter({ hasText: WHY });
  await expect(closed).toContainText('Closed by HR');
  await expect(closed).not.toContainText('Withdrawn');
  await expect(person.getByRole('main')).not.toContainText(HIDDEN);
  await person.context().close();
});
