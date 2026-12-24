import { expect, test, type Browser, type Page } from '@playwright/test';
import { createTestClient } from '@solarhr/db/testing';
import { hydrated } from '../auth/fixtures';
import { enrolTotp, finishEnrolment, signInStaff } from '../auth/flows';

/*
 * "Can a company enter the rest of itself": on the real site (its own server and database, made by
 * the setup screen in `real-site/from-empty.spec.ts`), one administrator proposes and a second
 * approves, at 1440 px and at 360 px: a legal entity (PAN and bank sealed, shown masked), a
 * location, a document type, and a limit in the leave route. Words are asserted, not pictures.
 *
 * It runs after the whole access chain (project `real-site-company` depends on the last of it): the
 * access tests need the site to have ONE administrator until they appoint the second, so nobody is
 * made here. The two people are the ones that chain leaves: the first administrator the setup screen
 * made and the second the chain appointed (found by their role). Only their authenticators are reset
 * so this file can enrol its own, as the access chain does.
 */

const realUrl = (() => {
  const url = new URL(
    process.env.DATABASE_URL ?? 'postgres://solarhr:solarhr@localhost:5433/solarhr',
  );
  url.pathname = `${url.pathname}_real`;
  return url.toString();
})();

// A retry would meet the first run's entities (their codes are taken): none.
test.describe.configure({ mode: 'serial', retries: 0 });

interface Person {
  email: string;
  password: string;
}

/** The first administrator, made by the setup screen. */
const OWNER: Person = { email: 'owner@example.test', password: 'a long test password, not secret' };
/** The password the access chain's second administrator chose through their invitation. */
const SECOND_PASSWORD = 'asha picks a long enough password';

const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'phone', width: 360, height: 780 },
] as const;

/**
 * The two administrators the site has now, their second factors reset so each can enrol again here.
 * The second is whoever else holds the administrator role (the access chain appointed them).
 */
async function administrators(): Promise<{ first: Person; second: Person }> {
  const client = createTestClient(realUrl, { max: 2 });
  try {
    const found = await client.pool.query<{ id: string; email: string }>(
      `select distinct u.id, u.email from users u
         join role_assignments ra on ra.user_id = u.id
         join roles r on r.id = ra.role_id
        where r.key = 'admin' and u.email <> $1
          and (ra.effective_to is null or ra.effective_to >= current_date)`,
      [OWNER.email],
    );
    const second = found.rows[0];
    if (!second)
      throw new Error('the access chain appoints a second administrator before this test');
    for (const email of [OWNER.email, second.email]) {
      const user = await client.pool.query<{ id: string }>(
        `select id from users where email = $1`,
        [email],
      );
      await client.pool.query(`delete from two_factors where user_id = $1`, [user.rows[0]!.id]);
      await client.pool.query(`update users set two_factor_enabled = false where id = $1`, [
        user.rows[0]!.id,
      ]);
    }
    return { first: OWNER, second: { email: second.email, password: SECOND_PASSWORD } };
  } finally {
    await client.close();
  }
}

/** What the database holds, for the things a card on the screen may also say. */
async function stored<T>(text: string, params: unknown[]): Promise<T[]> {
  const client = createTestClient(realUrl, { max: 1 });
  try {
    return (await client.pool.query(text, params)).rows as T[];
  } finally {
    await client.close();
  }
}

async function signedIn(browser: Browser, baseURL: string, person: Person): Promise<Page> {
  const context = await browser.newContext({ baseURL, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await signInStaff(page, person);
  await enrolTotp(page, person);
  await finishEnrolment(page);
  await hydrated(page);
  return page;
}

async function choose(page: Page, label: string | RegExp, option: string) {
  await page.getByRole('combobox', { name: label }).first().click();
  await page.getByRole('option', { name: option }).click();
}

/** Fails with what the page said, so a failed step in CI explains itself. */
async function sees(page: Page, what: string, check: () => Promise<void>) {
  try {
    await check();
  } catch (error) {
    const text = (
      await page
        .locator('body')
        .innerText()
        .catch(() => '')
    ).replace(/\s+/g, ' ');
    throw new Error(
      `${what}: ${(error as Error).message.split('\n')[0]} | page says: ${text.slice(0, 1800)}`,
      { cause: error },
    );
  }
}

/**
 * Presses the Approve button of the decision on the page and waits for the server's answer. A
 * failure says what buttons the page had and which requests the click made.
 */
async function approve(page: Page, what: string) {
  const requests: string[] = [];
  const onRequest = (request: { url(): string; method(): string }) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) requests.push(`${request.method()} ${url.pathname}`);
  };
  page.on('request', onRequest);
  try {
    const button = page.getByRole('button', { name: 'Approve', exact: true });
    await expect(button, `${what}: the page has an Approve button`).toHaveCount(1, {
      timeout: 60_000,
    });
    await expect(button).toBeEnabled();
    const answer = page.waitForResponse(
      async (r) =>
        r.url().includes('/api/trpc/') &&
        (r.url().includes('approvals.request.approve') ||
          (r.request().postData() ?? '').includes('approvals.request.approve')),
      { timeout: 60_000 },
    );
    await button.click();
    const response = await answer;
    const body = (await response.text()).slice(0, 1200);
    expect(response.ok(), `${what}: the server answered ${response.status()} ${body}`).toBe(true);
  } catch (error) {
    const buttons = await page
      .getByRole('button')
      .allInnerTexts()
      .catch(() => []);
    throw new Error(
      `${what}: ${(error as Error).message.split('\n')[0]} | buttons: ${buttons.join(' / ').slice(0, 600)} | requests: ${requests.slice(-12).join(', ')}`,
      { cause: error },
    );
  } finally {
    page.off('request', onRequest);
  }
}

/** Opens a screen as a person and waits until it is ready. */
async function open(page: Page, path: string, heading: string) {
  await page.goto(path);
  await hydrated(page);
  // The development server compiles a screen when it is first opened.
  await expect(page.getByRole('heading', { name: heading, level: 1 })).toBeVisible({
    timeout: 90_000,
  });
}

test('one administrator proposes and a second approves, at 1440 px and at 360 px', async ({
  browser,
  baseURL,
}) => {
  test.setTimeout(1_200_000);
  const { first, second } = await administrators();
  const maker = await signedIn(browser, baseURL!, first);
  const checker = await signedIn(browser, baseURL!, second);

  for (const [index, size] of SIZES.entries()) {
    await maker.setViewportSize(size);
    await checker.setViewportSize(size);
    const n = index + 1;
    const entityName = `Second Solar Works ${n} Private Limited`;
    const pan = `BBBBB222${n}B`;
    const account = `5566778899${n}0`;

    // 1. A legal entity, with its identifiers.
    await open(maker, '/staff/settings/company', 'Legal entities');
    await maker.getByRole('button', { name: 'Add legal entity' }).first().click();
    await maker.getByLabel('Code', { exact: true }).fill(`SW${n}`);
    await maker.getByLabel('Legal name', { exact: true }).fill(entityName);
    await maker.getByLabel('PAN', { exact: true }).fill(pan);
    await maker.getByLabel('Address line 1', { exact: true }).fill('2 Example Road');
    await maker.getByLabel('City', { exact: true }).fill('Nagpur');
    await choose(maker, 'State', 'Maharashtra (MH)');
    await maker.getByLabel('Pincode', { exact: true }).fill('440001');
    await maker.getByRole('button', { name: 'Add a registration' }).click();
    await maker.getByLabel('Number', { exact: true }).fill(`MHBAN1234567${`00${n}`}`);
    await maker.getByLabel(/^Bank/).first().fill('Example Bank');
    await maker.getByLabel(/^IFSC/).fill('EXMP0000001');
    await maker.getByLabel(/^Account name/).fill('Second Solar salary');
    await maker.getByLabel(/^Account number/).fill(account);
    await maker.getByRole('button', { name: 'Send for approval' }).click();
    await sees(maker, 'the entity was sent for approval', () =>
      expect(maker.getByText('Sent for approval').first()).toBeVisible(),
    );
    // Nothing exists yet; the proposer is told why they cannot approve it themselves.
    await expect(maker.getByText('Waiting for a decision')).toBeVisible();
    await expect(
      maker.getByText('You made this change. A second person has to approve it.').first(),
    ).toBeVisible();

    await open(checker, '/staff/settings/company', 'Legal entities');
    await expect(checker.getByText(entityName).first()).toBeVisible();
    await approve(checker, 'approve');
    await sees(checker, 'the entity was approved', async () => {
      await expect(checker.getByText('Waiting for a decision')).toHaveCount(0, { timeout: 60_000 });
    });
    await checker.reload();
    await hydrated(checker);
    const row = checker
      .getByRole(size.width < 600 ? 'button' : 'row', { name: new RegExp(entityName) })
      .first();
    await sees(checker, 'the entity is in the list', () =>
      expect(row).toBeVisible({ timeout: 60_000 }),
    );
    // Sealed in the database: the full PAN is in no column, the last four are kept for the mask.
    const [sealed] = await stored<{
      pan_enc: string | null;
      pan_last4: string | null;
      legal_name: string;
    }>(`select pan_enc, pan_last4, legal_name from legal_entities where code = $1`, [`SW${n}`]);
    expect(sealed?.pan_last4).toBe(pan.slice(-4));
    expect(JSON.stringify(sealed)).not.toContain(pan);
    expect(sealed?.pan_enc).toBeTruthy();
    // Masked on screen: the full PAN and account number appear nowhere.
    await row.click();
    await sees(checker, 'the entity opens', () =>
      checker.waitForURL(/\/staff\/settings\/company\/[0-9a-f-]{36}/, { timeout: 120_000 }),
    );
    await expect(checker.getByRole('heading', { name: entityName, level: 1 })).toBeVisible({
      timeout: 90_000,
    });
    await expect(checker.getByText(`XXXXXX${pan.slice(-4)}`).first()).toBeVisible();
    await expect(checker.locator('body')).not.toContainText(pan);
    await checker.getByRole('tab', { name: 'Registrations and bank' }).click();
    await expect(checker.getByText(`XXXXXX${account.slice(-4)}`)).toBeVisible();
    await expect(checker.locator('body')).not.toContainText(account);
    await expect(checker.getByText(`MHBAN1234567${`00${n}`}`)).toBeVisible();

    // 2. A location, with the state that decides professional tax.
    await open(maker, '/staff/settings/locations', 'Locations');
    await maker.getByRole('button', { name: 'Add location' }).first().click();
    await maker.getByLabel('Code', { exact: true }).fill(`NGP-${n}`);
    await maker.getByLabel('Name', { exact: true }).fill(`Nagpur office ${n}`);
    await choose(maker, 'Legal entity', `SW${n} · ${entityName}`);
    await maker.getByLabel('City', { exact: true }).fill('Nagpur');
    await choose(maker, 'State', 'Maharashtra (MH)');
    await maker.getByRole('button', { name: 'Send for approval' }).click();
    await expect(maker.getByText('Sent for approval').first()).toBeVisible();
    await open(checker, '/staff/settings/locations', 'Locations');
    // What the approver reads before deciding: the state and the entity, before and after.
    await expect(checker.getByText('Maharashtra (MH)').first()).toBeVisible();
    await approve(checker, 'approve');
    // Stored, not only said by the card: the place exists, with its state, on the new entity.
    await expect
      .poll(
        async () =>
          (
            await stored<{ state_code: string; entity: string }>(
              `select l.state_code, e.code as entity from locations l
               join legal_entities e on e.id = l.legal_entity_id where l.code = $1`,
              [`NGP-${n}`],
            )
          )[0],
        { timeout: 60_000 },
      )
      .toEqual({ state_code: 'MH', entity: `SW${n}` });
    await checker.reload();
    await hydrated(checker);
    await expect(
      checker
        .getByRole(size.width < 600 ? 'button' : 'row', { name: new RegExp(`Nagpur office ${n}`) })
        .first(),
    ).toBeVisible();

    // 3. A document type: proposed like the rest, approved by a second person.
    await open(maker, '/staff/settings/document-types', 'Document types');
    await maker.getByRole('button', { name: 'Add document type' }).first().click();
    await maker.getByLabel('Name', { exact: true }).fill(`Site permit ${n}`);
    await maker.getByRole('button', { name: 'Send for approval' }).click();
    await expect(maker.getByText('Sent for approval').first()).toBeVisible();
    expect(
      await stored(`select 1 from document_types where key = $1`, [`site_permit_${n}`]),
    ).toHaveLength(0);
    await open(checker, '/staff/settings/document-types', 'Document types');
    await approve(checker, 'approve');
    await expect
      .poll(
        async () =>
          (await stored(`select 1 from document_types where key = $1`, [`site_permit_${n}`]))
            .length,
        { timeout: 60_000 },
      )
      .toBe(1);
    await maker.reload();
    await hydrated(maker);
    await expect(
      maker
        .getByRole(size.width < 600 ? 'button' : 'row', { name: new RegExp(`Site permit ${n}`) })
        .first(),
    ).toBeVisible();

    // 4. A limit in the leave route: the step applies to everyone until a number is set.
    await open(maker, '/staff/settings/approval-limits', 'Limits in approval routes');
    if (n === 1) {
      await expect(
        maker.getByText('Every leave request goes to HR approval until a limit is set.'),
      ).toBeVisible();
    }
    const limit = n === 1 ? '5' : '7';
    await maker
      .getByLabel('Days of leave above which HR also approves', { exact: true })
      .fill(limit);
    await expect(
      maker.getByText(`Leave of more than ${limit} days also goes to HR approval.`).first(),
    ).toBeVisible();
    // Each limit has its own form; this one is the leave route's.
    await maker
      .locator('form')
      .filter({ hasText: 'Days of leave above which HR also approves' })
      .getByRole('button', { name: 'Send for approval' })
      .click();
    await expect(maker.getByText(`Waiting for approval: a limit of ${limit}.`)).toBeVisible();
    await open(checker, '/staff/settings/approval-limits', 'Limits in approval routes');
    await approve(checker, 'approve');
    await expect(
      checker.getByText(`Leave of more than ${limit} days also goes to HR approval.`, {
        exact: true,
      }),
    ).toBeVisible();
  }
});
