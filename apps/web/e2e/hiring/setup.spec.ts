import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { HIRING_ADMIN_STATE } from './env';
import { closeHiringDb, query, restoreHiringSeed, seatId } from './support';

/** Starts the hiring tests from the demo data, signs in the HR administrator the screen checks share, and warms the routes. */
setup('restore the demo data, sign in and warm the routes', async ({ context, baseURL }) => {
  setup.setTimeout(300_000);
  await restoreHiringSeed();
  await closeHiringDb();
  await signInAs(context, baseURL!, 'Hana Demo-Hiring', ['hr_admin']);
  await closeOrgDb();
  await context.storageState({ path: HIRING_ADMIN_STATE });

  // One draft for the vacant Design Engineer seat, complete, so the list and the wizard steps look
  // the same in every run and every test. Its number is pinned so it does not depend on the date.
  const made = await context.request.post('/api/trpc/hiring.requisitions.startFromSeat?batch=1', {
    data: { 0: { positionId: await seatId('POS-0006') } },
  });
  if (!made.ok()) throw new Error(`could not start the draft: ${made.status()}`);
  const id = ((await made.json()) as { result: { data: { id: string } } }[])[0]!.result.data.id;
  const update = await context.request.post('/api/trpc/hiring.requisitions.update?batch=1', {
    data: {
      0: {
        id,
        patch: {
          budgetMaxPaise: '90000000',
          targetJoinDate: '2027-01-19',
          justification: 'A design engineer is needed for the new plants this year.',
        },
      },
    },
  });
  if (!update.ok()) throw new Error(`could not complete the draft: ${update.status()}`);
  await query(`update requisitions set number = 'REQ/DHE/E2E/0001' where id = $1`, [id]);
  await closeHiringDb();

  const page = await context.newPage();
  for (const path of [
    '/staff/hiring/requisitions',
    '/staff/hiring/requisitions/new',
    '/staff/hiring/openings',
    '/staff/hiring/job-descriptions',
    '/staff/hiring/sources',
    '/careers',
    '/careers/quality-engineer-ahmedabad-demo',
    '/careers/quality-engineer-ahmedabad-demo/apply',
    '/candidate/sign-in',
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await page.close();
});
