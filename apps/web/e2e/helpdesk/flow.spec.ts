import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { expect, hydrated, test } from '../auth/fixtures';
import { pickDateAnywhere } from '../shared/pick-date';
import {
  ASHA_STATE,
  BALA_STATE,
  CHAIR_STATE,
  DESK_STATE,
  EXTERNAL_STATE,
  MATTER_FILE,
  MEMBER_STATE,
  PEOPLE,
  STORY,
  tagged,
} from './env';

/*
 * The help desk told once at the project's width (1440 and 360 px), in order: HR writes an FAQ article;
 * an employee asks a question and is offered the article while she types; the desk answers and waits for
 * her, writes an internal note she never sees, she answers, the desk resolves, she reopens; then she raises
 * a complaint of sexual harassment through the wizard, naming the person and a committee member: before
 * sending she sees by name who can read it (the named member left out). The committee reads it, serves it
 * on the person, who reads only what was served and replies; the named member sees nothing; the external
 * member reads it. Each run uses its own subject and article, so the two widths do not meet.
 */

test.describe.configure({ mode: 'serial' });

const tag = (name: string) => (name.endsWith('phone') ? 'phone' : 'desktop');
let matterUrl = '';

async function as(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(path);
  await hydrated(page);
  return page;
}

test.afterAll(async () => {
  // Nothing to close: the people are removed by the teardown project.
});

test('HR writes an FAQ article', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({
    storageState: DESK_STATE,
    viewport: info.project.use.viewport ?? null,
  });
  const page = await as(context, '/staff/help/faq');
  await page.getByTestId('faq-new').click();
  await page.getByTestId('faq-title').fill(tagged(STORY.faqTitle, tag(info.project.name)));
  await page.getByTestId('faq-body').fill(STORY.faqBody);
  await page.getByTestId('faq-save').click();
  await expect(
    page
      .getByTestId('faq-item')
      .filter({ hasText: tag(info.project.name) })
      .first(),
  ).toBeVisible();
  await context.close();
});

test('an employee asks, is offered the article while she types, and the desk answers', async ({
  browser,
}, info) => {
  test.setTimeout(300_000);
  const t = tag(info.project.name);
  // Unique per attempt: a retry never meets the case an earlier attempt left.
  const subject = tagged(STORY.subject, `${t} ${info.retry}${Date.now().toString(36)}`);
  const viewport = info.project.use.viewport ?? null;
  const asha = await browser.newContext({ storageState: ASHA_STATE, viewport });
  const page = await as(asha, '/staff/help/new');
  await expect(page.getByRole('heading', { name: 'Ask HR' }).first()).toBeVisible();
  await page.getByTestId('new-case-category').getByRole('combobox').click();
  await page.getByRole('option', { name: 'Leave and attendance' }).click();
  await page.getByTestId('new-case-subject').fill(subject);
  await expect(page.getByTestId('faq-suggestions')).toContainText(tagged(STORY.faqTitle, t));
  await page.getByTestId('new-case-body').fill(STORY.question);
  await page.getByTestId('new-case-send').click();
  await page.waitForURL(/\/staff\/help\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: subject }).first()).toBeVisible();
  await expect(page.getByTestId('case-status')).toContainText('Open');
  await expect(page.getByText(STORY.question)).toBeVisible();

  // The desk finds it in the queue, answers and waits for her, and writes a note only the desk reads.
  const desk = await browser.newContext({ storageState: DESK_STATE, viewport });
  const queue = await as(desk, '/staff/help/queue');
  await expect(queue.getByRole('heading', { name: 'Help desk' }).first()).toBeVisible();
  await queue.getByTestId('case-row').filter({ hasText: subject }).first().click();
  await queue.waitForURL(/\/staff\/help\/[0-9a-f-]{36}$/);
  await queue.getByTestId('case-reply-body').fill(STORY.reply);
  await queue.getByTestId('case-wait').check();
  await queue.getByTestId('case-reply-send').click();
  await expect(queue.getByTestId('case-status')).toContainText('Waiting for you');
  await queue.getByTestId('case-note-body').fill(STORY.note);
  await queue.getByTestId('case-note-send').click();
  await expect(queue.getByTestId('case-internal').first()).toBeVisible();
  await expect(queue.getByTestId('case-conversation')).toContainText(STORY.reply);

  // She sees the reply and never the note.
  await page.reload();
  await hydrated(page);
  await expect(page.getByTestId('case-conversation')).toContainText(STORY.reply, {
    timeout: 30_000,
  });
  await expect(page.getByTestId('case-status')).toContainText('Waiting for you');
  await expect(page.getByText(STORY.note)).toHaveCount(0);
  await expect(page.getByTestId('case-internal')).toHaveCount(0);
  await page.getByTestId('case-reply-body').fill(STORY.answer);
  await page.getByTestId('case-reply-send').click();
  await expect(page.getByTestId('case-status')).toContainText('Open');

  // The desk resolves; she reopens.
  await queue.reload();
  await hydrated(queue);
  await queue.getByTestId('case-resolve').click();
  await expect(queue.getByTestId('case-status')).toContainText('Resolved');
  await page.reload();
  await hydrated(page);
  await expect(page.getByTestId('case-status')).toContainText('Resolved');
  await page.getByTestId('case-reopen').click();
  await expect(page.getByTestId('case-status')).toContainText('Open');

  // The queue's own views: the case is the desk's (the first reply took it).
  await queue.goto('/staff/help/queue?filter=mine');
  await hydrated(queue);
  await expect(queue.getByTestId('case-row').filter({ hasText: subject }).first()).toBeVisible();
  await asha.close();
  await desk.close();
});

test('an employee raises a complaint, sees by name who can read it, and the committee takes it up', async ({
  browser,
}, info) => {
  test.setTimeout(420_000);
  const viewport = info.project.use.viewport ?? null;
  const asha = await browser.newContext({ storageState: ASHA_STATE, viewport });
  const page = await as(asha, '/staff/confidential/new');
  await expect(page.getByRole('heading', { name: 'Raise a complaint' }).first()).toBeVisible();
  await page.getByTestId('wizard-kind').getByText('Complaint of sexual harassment').click();
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('wizard-respondent-input').fill('Bala Menon');
  await page.getByTestId('wizard-respondent-result').filter({ hasText: PEOPLE.bala }).click();
  await page.getByTestId('wizard-named-input').fill('Mohan Member');
  await page.getByTestId('wizard-named-result').filter({ hasText: PEOPLE.member }).click();
  await page.getByTestId('wizard-next').click();

  await page.getByTestId('wizard-words').fill(STORY.words);
  const earlier = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
  await pickDateAnywhere(
    page,
    page.getByTestId('wizard-incident').getByRole('button').first(),
    earlier,
  );
  await page.getByTestId('wizard-next').click();

  // Before sending: exactly who will read it, by name; the member she named is left out and shown so.
  const readers = page.getByTestId('wizard-readers');
  await expect(readers).toContainText(PEOPLE.chair);
  await expect(readers).toContainText(PEOPLE.external);
  await expect(readers).not.toContainText(PEOPLE.member);
  await expect(page.getByTestId('wizard-excluded')).toContainText(PEOPLE.member);
  await expect(page.getByTestId('wizard-excluded')).toContainText('you named them');
  await expect(page.getByText('Nobody else can read it')).toBeVisible();
  await page.getByTestId('wizard-confirm').getByRole('checkbox').check();
  await page.getByTestId('wizard-submit').click();
  await page.waitForURL(/\/staff\/confidential\/[0-9a-f-]{36}$/);
  matterUrl = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { name: /IC-[A-Z]{4}-[A-Z]{4}/ }).first()).toBeVisible();
  const reference = (await page.locator('body').innerText()).match(/IC-[A-Z]{4}-[A-Z]{4}/)?.[0];
  expect(reference).toBeTruthy();
  mkdirSync(dirname(MATTER_FILE), { recursive: true });
  writeFileSync(
    MATTER_FILE,
    JSON.stringify({ id: matterUrl.split('/').pop(), reference, words: STORY.words }),
  );
  await expect(page.getByText(STORY.words)).toBeVisible();
  await expect(page.getByTestId('matter-entry').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Who can read' }).click();
  await expect(page.getByTestId('matter-reader')).toHaveCount(2);
  await expect(page.getByTestId('matter-excluded')).toContainText(PEOPLE.member);
  await asha.close();

  // The presiding member reads it, acknowledges it and serves it on the person.
  const chair = await browser.newContext({ storageState: CHAIR_STATE, viewport });
  const list = await as(chair, '/staff/confidential');
  const mine = list.getByTestId('matter-row').filter({ hasText: reference! });
  await expect(mine).toHaveCount(1);
  await mine.click();
  await list.waitForURL(/\/staff\/confidential\/[0-9a-f-]{36}$/);
  await expect(list.getByText(STORY.words)).toBeVisible();
  await list.getByRole('tab', { name: 'Committee' }).click();
  await list.getByTestId('matter-advance-acknowledged').click();
  await expect(list.getByTestId('matter-advance-inquiry')).toBeVisible();
  await list.getByTestId('matter-serve-open').click();
  await list.getByTestId('matter-serve-notice').fill(STORY.notice);
  await list.getByTestId('matter-serve-send').click();
  await expect(list.getByTestId('matter-serve')).toHaveCount(0);
  await chair.close();

  // The person complained about reads only the notice, and replies.
  const bala = await browser.newContext({ storageState: BALA_STATE, viewport });
  const own = await as(bala, '/staff/confidential');
  const served = own.getByTestId('matter-row').filter({ hasText: reference! });
  await expect(served).toHaveCount(1);
  await expect(served).toContainText('Served on you');
  await own.goto(matterUrl);
  await hydrated(own);
  await expect(own.getByText(STORY.notice)).toBeVisible();
  await expect(own.getByText(STORY.words)).toHaveCount(0);
  await expect(own.getByTestId('matter-entry')).toHaveCount(1);
  await own.getByTestId('matter-body').fill(STORY.replyToNotice);
  await own.getByTestId('matter-send').click();
  await expect(own.getByTestId('matter-entry')).toHaveCount(2);
  await bala.close();

  // The member who was named sees nothing; the external member reads it.
  const member = await browser.newContext({ storageState: MEMBER_STATE, viewport });
  const none = await as(member, '/staff/confidential');
  await expect(none.getByTestId('matters-list')).toBeVisible();
  await expect(none.getByTestId('matter-row').filter({ hasText: reference! })).toHaveCount(0);
  await none.goto(matterUrl);
  await hydrated(none);
  await expect(none.getByTestId('matter-notfound')).toBeVisible();
  await expect(none.getByText(STORY.words)).toHaveCount(0);
  await member.close();

  const external = await browser.newContext({ storageState: EXTERNAL_STATE, viewport });
  const outside = await as(external, matterUrl);
  await expect(outside.getByText(STORY.words)).toBeVisible();
  await expect(outside.getByText(STORY.replyToNotice)).toBeVisible();
  await external.close();
});

test('the person is told what the area is before she raises anything', async ({
  browser,
}, info) => {
  const asha = await browser.newContext({
    storageState: ASHA_STATE,
    viewport: info.project.use.viewport ?? null,
  });
  const page = await as(asha, '/staff/confidential');
  await expect(page.getByText('Who can read these').first()).toBeVisible();
  await expect(
    page.getByText('Not HR, not the administrator, not a manager.').first(),
  ).toBeVisible();
  await asha.close();
});
