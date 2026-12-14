import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import { issueHandover, listAssetTypes, signHandover } from '@solarhr/module-assets';
import { getObjectStore } from '@solarhr/core/storage';
import { decideExit, resign, signOffItem } from '@solarhr/module-offboarding';
import { enrolTotpViaApi } from '../auth/flows';
import { closeOrgDb, createOrgStaff } from '../org/db';
import {
  OFF_APPROVER_STATE,
  OFF_ASIDE_STATE,
  OFF_ENDED_STATE,
  OFF_HR_STATE,
  OFF_IT_STATE,
  OFF_KEYBOARD_STATE,
  OFF_MANAGER_STATE,
  OFF_OFFICE_STATE,
  OFF_PAYROLL_STATE,
  OFF_PEOPLE,
  OFF_SCREENS_STATE,
  OFF_SEATS,
  OFF_STORY_STATE,
  OFF_TARGET_STATE,
  addDays,
  type OffRunEnv,
} from './env';
import {
  actorById,
  as,
  closeOffDb,
  makePerson,
  query,
  restoreOffData,
  today,
  unpinClocks,
  writeEnv,
} from './support';

/*
 * Clean data of this package's own: invented people on seats of their own (a manager and four
 * people reporting to them), desks that clear items (IT, administration, payroll), two HR people,
 * and for the screens one approved resignation with one item cleared. The story, the termination
 * the keyboard check and the two set-aside stories each have their own person. Every one signs in
 * here once.
 */

const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('make the people, the seats and the sign-ins', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  unpinClocks();
  await restoreOffData();

  const roles: Record<keyof typeof OFF_PEOPLE, string[]> = {
    hr: ['hr_admin'],
    approver: ['hr_admin'],
    manager: ['hiring_manager', 'employee'],
    screens: ['employee'],
    story: ['employee'],
    keyboard: ['employee'],
    target: ['employee'],
    it: ['it_support'],
    office: ['office_admin'],
    payroll: ['payroll'],
    aside: ['employee'],
    ended: ['employee'],
  };
  const states: Record<keyof typeof OFF_PEOPLE, string> = {
    hr: OFF_HR_STATE,
    approver: OFF_APPROVER_STATE,
    manager: OFF_MANAGER_STATE,
    screens: OFF_SCREENS_STATE,
    story: OFF_STORY_STATE,
    keyboard: OFF_KEYBOARD_STATE,
    target: OFF_TARGET_STATE,
    it: OFF_IT_STATE,
    office: OFF_OFFICE_STATE,
    payroll: OFF_PAYROLL_STATE,
    aside: OFF_ASIDE_STATE,
    ended: OFF_ENDED_STATE,
  };
  const users = {} as OffRunEnv['users'];
  let story: OffRunEnv['story'] | undefined;
  for (const key of Object.keys(roles) as (keyof typeof OFF_PEOPLE)[]) {
    const context = await browser.newContext(own(baseURL!));
    const staff = await createOrgStaff(OFF_PEOPLE[key], roles[key]);
    const { secret } = await enrolTotpViaApi(context.request, baseURL!, staff);
    await context.storageState({ path: states[key] });
    await context.close();
    users[key] = staff.id;
    if (key === 'story') story = { email: staff.email, password: staff.password, secret };
  }

  const persons = {} as OffRunEnv['persons'];
  // The manager's seat first: the others report to it.
  for (const key of Object.keys(OFF_SEATS) as (keyof typeof OFF_SEATS)[]) {
    persons[key] = await makePerson({
      seatCode: OFF_SEATS[key],
      title: key === 'manager' ? 'Quality Manager' : 'Quality Engineer',
      fullName: OFF_PEOPLE[key],
      userId: users[key],
      email: `${key}.off@demo.solarhr.test`,
      ...(key === 'manager' ? {} : { reportsTo: OFF_SEATS.manager }),
    });
  }

  const hr = await actorById(users.hr);
  const store = getObjectStore();
  // The story employee holds a safety helmet: the asset item stays open until it is cleared.
  const types = await as(hr, (s) => listAssetTypes(s));
  const helmet = types.find((t) => t.code === 'HELMET')!.id;
  const handover = await as(hr, (s) =>
    issueHandover(s, { personId: persons.story, items: [{ typeId: helmet }] }, { store }),
  );
  const storyActor = await actorById(users.story);
  await as(storyActor, (s) =>
    signHandover(
      s,
      { handoverId: handover.id, method: 'typed', typedName: OFF_PEOPLE.story },
      { store },
    ),
  );

  // The screens' employee: an approved resignation, its last day 20 days ahead, IT cleared.
  const sona = await actorById(users.screens);
  const raised = await as(sona, (s) => resign(s, { note: 'Moving to Bengaluru with my family.' }));
  await as(await actorById(users.manager), (s) =>
    decideExit(s, { caseId: raised.id, action: 'approve' }),
  );
  const lastDay = addDays(today(), 20);
  const [notice] = await query<{ ends: string; required: number }>(
    `select (notice_start + greatest(notice_required_days - 1, 0))::text as ends,
            notice_required_days as required
       from exit_cases where id = $1`,
    [raised.id],
  );
  const early = notice!.required > 0 && lastDay < notice!.ends;
  await as(await actorById(users.approver), (s) =>
    decideExit(s, {
      caseId: raised.id,
      action: 'approve',
      lastDay,
      release: early ? 'early_release' : 'none',
      releaseReason: early ? 'Joining the new employer on the first of the month' : null,
    }),
  );
  const [it] = await query<{ id: string }>(
    `select id from exit_clearance_items where case_id = $1 and item_key = 'it'`,
    [raised.id],
  );
  await as(hr, (s) => signOffItem(s, { itemId: it!.id, status: 'cleared' }));

  writeEnv({ today: today(), persons, users, screensCase: raised.id, story: story! });
  await closeOffDb();
  await closeOrgDb();
});
