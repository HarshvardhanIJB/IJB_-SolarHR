import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import { enrolTotpViaApi } from '../auth/flows';
import { closeOrgDb, createOrgStaff } from '../org/db';
import {
  ABSENCE_CHECKER_STATE,
  ABSENCE_HR_STATE,
  ABSENCE_PEOPLE,
  ABSENCE_PERSON_STATE,
} from './env';
import { closeAbsenceDb, makeAbsentPerson, restoreAbsenceData } from './support';

/* Invented people of this package's own: two HR administrators and a person who stopped coming. */

const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('make the people and their sign-ins', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  await restoreAbsenceData();
  let personUser = '';
  for (const [key, roles, state] of [
    ['hr', ['hr_admin'], ABSENCE_HR_STATE],
    ['checker', ['hr_admin'], ABSENCE_CHECKER_STATE],
    ['person', ['employee'], ABSENCE_PERSON_STATE],
  ] as const) {
    const context = await browser.newContext(own(baseURL!));
    const staff = await createOrgStaff(ABSENCE_PEOPLE[key], [...roles]);
    await enrolTotpViaApi(context.request, baseURL!, staff);
    await context.storageState({ path: state });
    await context.close();
    if (key === 'person') personUser = staff.id;
  }
  await makeAbsentPerson(personUser);
  await closeAbsenceDb();
  await closeOrgDb();
});
