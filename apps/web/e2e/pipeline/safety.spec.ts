import { expect, test } from '../auth/fixtures';
import { staffSession } from '../hiring/session';
import {
  closePipelineDb,
  DEMO,
  demoOpeningId,
  query,
  restorePipelineData,
  seedDemoCandidates,
} from './support';

/*
 * Who sees what, through the real routes: a hiring manager of the opening's department sees the
 * board but not the phone numbers or the settings; a manager of another department sees nothing; a
 * person without hiring access sees no way in. Phone and e-mail stay masked without the contact
 * permission, in the page text and in what the server sends.
 */

test.afterAll(async () => {
  await restorePipelineData();
  await closePipelineDb();
});

test('masking, scope and access on the real screens', async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  await restorePipelineData();
  await seedDemoCandidates();
  const openingId = await demoOpeningId();
  const [dept] = await query<{ code: string }>(
    `select d.code from job_openings o join departments d on d.id = o.department_id where o.id = $1`,
    [openingId],
  );
  const boardUrl = `/staff/hiring/openings/${openingId}/pipeline`;
  const manager = await staffSession(browser, baseURL!, 'Mona Demo-Manager', 'hiring_manager', {
    scope: { department: dept!.code },
  });
  const elsewhere = await staffSession(browser, baseURL!, 'Esha Demo-Elsewhere', 'hiring_manager', {
    scope: { department: 'FIN' },
  });
  const nobody = await staffSession(browser, baseURL!, 'Ivan Demo-Interviewer', 'interviewer');
  const hr = await staffSession(browser, baseURL!, 'Hana Demo-Safety', 'hr_admin');

  // The manager of the department: board yes; contact details masked; no export, pool or settings.
  const responses: string[] = [];
  manager.page.on('response', async (r) => {
    if (r.url().includes('/api/trpc/pipeline.')) responses.push(await r.text().catch(() => ''));
  });
  await manager.page.goto(boardUrl);
  await expect(manager.page.getByTestId('pipeline-board')).toBeVisible();
  await expect(manager.page.getByRole('button', { name: 'Export to Excel' })).toHaveCount(0);
  const chitra = (
    await query<{ candidate_id: string }>(
      `select candidate_id from application_pipeline where application_id = (select id from applications where phone = $1)`,
      [`+91${DEMO[2]!.phone}`],
    )
  )[0]!;
  await manager.page.goto(`/staff/hiring/candidates/${chitra.candidate_id}`);
  await expect(manager.page.getByRole('heading', { name: DEMO[2]!.name, level: 1 })).toBeVisible();
  await expect(manager.page.getByTestId('candidate-phone')).toContainText('•');
  await expect(manager.page.getByTestId('candidate-email')).toContainText('•');
  const page = await manager.page.content();
  expect(page).not.toContain(DEMO[2]!.phone);
  expect(page).not.toContain(DEMO[2]!.email);
  expect(responses.join('')).not.toContain(DEMO[2]!.phone);
  await manager.page.goto('/staff/hiring/talent-pool');
  await expect(manager.page.getByText("You don't have access to this")).toBeVisible();
  await manager.page.goto('/staff/hiring/pipeline-settings');
  await expect(manager.page.getByText("You don't have access to this")).toBeVisible();

  // HR sees the numbers.
  await hr.page.goto(`/staff/hiring/candidates/${chitra.candidate_id}`);
  await expect(hr.page.getByTestId('candidate-phone')).toContainText(DEMO[2]!.phone);

  // Another department: the opening and its candidates are not found.
  await elsewhere.page.goto(boardUrl);
  await expect(elsewhere.page.getByText("You don't have access to this")).toBeVisible();
  await elsewhere.page.goto(`/staff/hiring/candidates/${chitra.candidate_id}`);
  await expect(elsewhere.page.getByText("You don't have access to this")).toBeVisible();

  // No hiring permissions at all.
  await nobody.page.goto(boardUrl);
  await expect(nobody.page.getByText("You don't have access to this")).toBeVisible();
  await nobody.page.goto('/staff/hiring/candidates');
  await expect(nobody.page.getByText("You don't have access to this")).toBeVisible();

  for (const s of [manager, elsewhere, nobody, hr]) await s.context.close();
});
