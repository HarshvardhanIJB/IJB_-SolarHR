import { expect, test } from '../auth/fixtures';
import { randomPhone } from '../auth/db';
import { signInCandidate } from './candidate';
import { resumePdf } from './files';
import { closeHiringDb, query, restoreHiringSeed } from './support';
import { staffSession, visitor } from './session';

/*
 * What the public may and may not see, and what the server refuses, through the real routes:
 * unpublished and closed openings, the internal budget, the resume upload route (type, size,
 * content, who may upload), duplicate applications and "only my own applications". These change
 * the demo opening for a moment and put it back.
 */

test.describe.configure({ mode: 'serial' });

const SLUG = 'quality-engineer-ahmedabad-demo';

test.afterEach(async () => {
  await restoreHiringSeed();
});
test.afterAll(async () => {
  await closeHiringDb();
});

const trpc = (path: string, input?: unknown) =>
  `/api/trpc/${path}?batch=1&input=${encodeURIComponent(JSON.stringify({ 0: input ?? {} }))}`;

test('unpublished and unknown openings are not served; closed ones say so; none of it is an error page', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await visitor(browser, baseURL!, false);
  await query(`update job_openings set status = 'unpublished' where slug = $1`, [SLUG]);
  const hidden = await page.goto(`/careers/${SLUG}`);
  expect(hidden!.status()).toBe(404);
  await page.goto('/careers');
  await expect(page.getByRole('heading', { name: 'No open roles right now' })).toBeVisible();
  expect(await page.content()).not.toContain('Quality Engineer');
  // The data route says the same: nothing for an unpublished slug.
  const api = await context.request.get(trpc('careers.get', { slug: SLUG }));
  expect(JSON.stringify(await api.json())).toContain('"state":"missing"');

  await query(`update job_openings set status = 'closed', closed_at = now() where slug = $1`, [
    SLUG,
  ]);
  const closed = await page.goto(`/careers/${SLUG}`);
  expect(closed!.status()).toBe(200);
  await expect(page.getByTestId('opening-closed')).toContainText('no longer open');
  expect(await page.locator('meta[name="robots"]').getAttribute('content')).toMatch(/noindex/);
  await expect(page.getByRole('link', { name: 'Apply now' })).toHaveCount(0);
  const apply = await page.goto(`/careers/${SLUG}/apply`);
  expect(apply!.status()).toBe(200);
  await expect(page.getByText('This role is no longer open.')).toBeVisible();

  // A past closing date closes it too.
  await query(
    `update job_openings set status = 'published', closed_at = null, closes_on = '2020-01-01' where slug = $1`,
    [SLUG],
  );
  await page.goto(`/careers/${SLUG}`);
  await expect(page.getByTestId('opening-closed')).toBeVisible();
  await context.close();
});

test('public responses carry no internal budget, requisition or staff-only field', async ({
  browser,
  baseURL,
}) => {
  const { context, page } = await visitor(browser, baseURL!, false);
  const list = await (await context.request.get(trpc('careers.list'))).text();
  const one = await (await context.request.get(trpc('careers.get', { slug: SLUG }))).text();
  const pageHtml = await (await page.goto(`/careers/${SLUG}`))!.text();
  for (const body of [list, one, pageHtml]) {
    expect(body).not.toMatch(
      /84000000|60000000|8,40,000|6,00,000|REQ\/DEMO|requisitionId|positionId|POS-00\d\d/,
    );
  }
  // Staff routes refuse a signed-out visitor.
  for (const path of [
    'hiring.requisitions.list',
    'hiring.openings.list',
    'hiring.applications.list',
  ]) {
    const response = await context.request.get(trpc(path));
    expect(response.status()).toBe(401);
  }
  await context.close();
});

test('the resume route checks who, what type, how big and what is inside', async ({
  browser,
  baseURL,
}) => {
  const guest = await visitor(browser, baseURL!, false);
  const form = (file: { name: string; mimeType: string; buffer: Buffer }) => ({
    multipart: { file, slug: SLUG },
  });
  const pdf = { name: 'resume.pdf', mimeType: 'application/pdf', buffer: resumePdf() };
  const post = (ctx: typeof guest.context, file: typeof pdf) =>
    ctx.request.post('/api/careers/resume', form(file));

  // Signed out: refused. Staff: refused (only candidates upload resumes here).
  expect((await post(guest.context, pdf)).status()).toBe(401);
  const staff = await staffSession(browser, baseURL!, 'Sana Demo-Staff', 'hr_admin');
  expect((await post(staff.context, pdf)).status()).toBe(403);

  const candidate = await visitor(browser, baseURL!, false);
  await signInCandidate(candidate.context, baseURL!, randomPhone().slice(3));
  const png = {
    name: 'photo.png',
    mimeType: 'image/png',
    buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
  };
  const wrongType = await post(candidate.context, png as never);
  expect(wrongType.status()).toBe(415);
  expect(((await wrongType.json()) as { error: string }).error).toBe(
    'errors.documents.mediaTypeNotAllowed',
  );

  // Looks like a PDF by its label, is not one inside: refused on its content.
  const fake = await post(candidate.context, {
    name: 'resume.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('<script>alert(1)</script>'),
  });
  expect(fake.status()).toBe(400);
  expect(((await fake.json()) as { error: string }).error).toBe('errors.documents.contentMismatch');

  // Over the 5 MB limit: refused before it is read.
  const big = await post(candidate.context, {
    name: 'big.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.concat([resumePdf(), Buffer.alloc(5 * 1024 * 1024 + 10, 32)]),
  });
  expect(big.status()).toBe(413);

  const ok = await post(candidate.context, pdf);
  expect(ok.status()).toBe(200);
  expect(((await ok.json()) as { documentId: string }).documentId).toMatch(/^[0-9a-f-]{36}$/);
  for (const s of [guest, candidate, staff]) await s.context.close();
});

test('one application per candidate and opening; each candidate sees only their own', async ({
  browser,
  baseURL,
}) => {
  const upload = async (ctx: Awaited<ReturnType<typeof visitor>>['context']) => {
    const r = await ctx.request.post('/api/careers/resume', {
      multipart: {
        file: { name: 'resume.pdf', mimeType: 'application/pdf', buffer: resumePdf() },
        slug: SLUG,
      },
    });
    expect(r.status()).toBe(200);
    return ((await r.json()) as { documentId: string }).documentId;
  };
  const answers = (resumeDocumentId: string, name: string) => ({
    slug: SLUG,
    fullName: name,
    totalExperienceYears: 4,
    currentLocation: 'Pune',
    noticePeriodDays: 30,
    solarExperience: false,
    resumeDocumentId,
    consentAccepted: true,
    consentVersion: '2026-11',
  });
  const submit = (ctx: Awaited<ReturnType<typeof visitor>>['context'], data: unknown) =>
    ctx.request.post('/api/trpc/careers.submit?batch=1', { data: { 0: data } });

  const a = await visitor(browser, baseURL!, false);
  const b = await visitor(browser, baseURL!, false);
  await signInCandidate(a.context, baseURL!, randomPhone().slice(3));
  await signInCandidate(b.context, baseURL!, randomPhone().slice(3));

  const first = await submit(a.context, answers(await upload(a.context), 'Anita Demo-First'));
  expect(first.status()).toBe(200);
  const again = await submit(a.context, answers(await upload(a.context), 'Anita Demo-First'));
  expect(again.status()).toBe(409); // already applied
  // Someone else's resume cannot be attached to my application.
  const stolen = await submit(b.context, answers(await upload(a.context), 'Bela Demo-Second'));
  expect(stolen.status()).toBe(400);
  const second = await submit(b.context, answers(await upload(b.context), 'Bela Demo-Second'));
  expect(second.status()).toBe(200);

  const mineA = await (await a.context.request.get(trpc('careers.mine'))).json();
  const mineB = await (await b.context.request.get(trpc('careers.mine'))).json();
  expect(mineA[0].result.data).toHaveLength(1);
  expect(mineB[0].result.data).toHaveLength(1);
  expect(mineA[0].result.data[0].id).not.toBe(mineB[0].result.data[0].id);
  // A candidate cannot call the staff routes.
  expect((await a.context.request.get(trpc('hiring.applications.list'))).status()).toBe(403);
  for (const s of [a, b]) await s.context.close();
});

test('a department-scoped manager cannot see another department’s requisitions', async ({
  browser,
  baseURL,
}) => {
  const eng = await staffSession(browser, baseURL!, 'Esha Demo-Engineering', 'hiring_manager', {
    scope: { department: 'ENG' },
  });
  const [demo] = await query<{ id: string }>(
    `select id from requisitions where number = 'REQ/DEMO/0001'`,
  ); // Quality
  const get = await eng.context.request.get(trpc('hiring.requisitions.get', { id: demo!.id }));
  expect(get.status()).toBe(404);
  const list = (await (await eng.context.request.get(trpc('hiring.requisitions.list'))).json()) as {
    result: { data: { number: string }[] };
  }[];
  expect(list[0]!.result.data.map((r) => r.number)).not.toContain('REQ/DEMO/0001');
  // Hold is refused even when they guess the id.
  const hold = await eng.context.request.post('/api/trpc/hiring.requisitions.hold?batch=1', {
    data: { 0: { id: demo!.id } },
  });
  expect([403, 404]).toContain(hold.status());
  await eng.page.goto('/staff/hiring/requisitions');
  await expect(eng.page.getByText('Quality Engineer')).toHaveCount(0);
  await eng.context.close();
});
