import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import { approveRequest } from '@solarhr/core';
import {
  addDays,
  assignBuddy,
  completeTask,
  confirmJoiningReport,
  getJoiningView,
  listMyTasks,
  openAcknowledgement,
  prepareConversion,
  prepareUndertaking,
  recordJoiningReport,
  setArrangements,
  signAcknowledgement,
  signJoiningReport,
} from '@solarhr/module-joining';
import { getObjectStore } from '@solarhr/core/storage';
import { enrolTotpViaApi } from '../auth/flows';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { signInCandidate } from '../hiring/candidate';
import {
  BUDDY_IMPORT_REF,
  BUDDY_SEAT,
  JNG_APPROVER_STATE,
  JNG_EMPLOYEE_STATE,
  JNG_HR_STATE,
  JNG_IT_STATE,
  JNG_MANAGER_STATE,
  JOINERS,
  MANAGER_IMPORT_REF,
  MANAGER_SEAT,
  PEOPLE,
  jngCandidateState,
  type JoiningRunEnv,
} from './env';
import {
  actorById,
  as,
  closeJoiningDb,
  joinerFor,
  makeColleague,
  makeDocuments,
  publishLetterTemplates,
  query,
  restoreJoiningData,
  runDates,
  setPassword,
  uniqueEmail,
  writeEnv,
} from './support';

/**
 * Starts the joining tests from clean data of this package's own: a manager and a buddy with seats of their
 * own, seven joiners whose offers are accepted through the offers services (the cases and the joinings open
 * by the hooks), and the logins the specs use. The joiner "screens" is brought part-way (arrangements, a
 * buddy, a task done, a policy signed); "employee" is converted all the way, so the probation and the staff
 * welcome page have someone to show; the others are left for the flow, the keyboard test and the refusals.
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};
const typed = (name: string) => ({
  method: 'typed' as const,
  typedName: name,
  consentAccepted: true as const,
});

setup('restore the data, accept the offers and sign in', async ({ browser, baseURL }) => {
  setup.setTimeout(900_000);
  await restoreJoiningData();
  const dates = runDates();

  const session = async (name: string, roles: string[], state?: string) => {
    const context = await browser.newContext(own(baseURL!));
    const staff = await signInAs(context, baseURL!, name, roles);
    if (state) await context.storageState({ path: state });
    return { context, staff };
  };
  const hrLogin = await session(PEOPLE.hr, ['hr_executive'], JNG_HR_STATE);
  const approverLogin = await session(PEOPLE.approver, ['hr_admin'], JNG_APPROVER_STATE);
  const itLogin = await session(PEOPLE.it, ['it_support'], JNG_IT_STATE);
  const managerLogin = await session(PEOPLE.manager, ['hiring_manager'], JNG_MANAGER_STATE);
  const buddyLogin = await session(PEOPLE.buddy, ['employee']);
  await buddyLogin.context.close();
  await itLogin.context.close();
  await managerLogin.context.close();
  await approverLogin.context.close();

  const managerPersonId = await makeColleague({
    seatCode: MANAGER_SEAT,
    title: 'Quality Lead',
    fullName: PEOPLE.manager,
    userId: managerLogin.staff.id,
    importRef: MANAGER_IMPORT_REF,
    workEmail: 'mira.demo@demo.solarhr.test',
    reportsToSeat: null,
    grade: 'L5',
  });
  const buddyPersonId = await makeColleague({
    seatCode: BUDDY_SEAT,
    title: 'Quality Engineer',
    fullName: PEOPLE.buddy,
    userId: buddyLogin.staff.id,
    importRef: BUDDY_IMPORT_REF,
    workEmail: 'bina.demo@demo.solarhr.test',
    reportsToSeat: MANAGER_SEAT,
    grade: 'L6',
  });

  const hr = await actorById(hrLogin.staff.id);
  const approver = await actorById(approverLogin.staff.id);
  const it = await actorById(itLogin.staff.id);
  // The probation tracker shows probations a long way off as "ending soon" in these tests (the setting is data).
  await query(`update joining_settings set probation_due_soon_days = 400`);

  const env: JoiningRunEnv = {
    ...dates,
    joinings: {},
    applications: {},
    persons: {},
    employee: { employmentId: '', email: '', password: '', userId: '' },
    managerPersonId,
    buddyPersonId,
    managerUserId: managerLogin.staff.id,
    buddyUserId: buddyLogin.staff.id,
  };
  const made: Record<string, Awaited<ReturnType<typeof joinerFor>>> = {};
  for (const key of Object.keys(JOINERS)) {
    made[key] = await joinerFor(key, dates, hr, approver, managerLogin.staff.email);
    env.joinings[key] = made[key]!.joiningId;
    env.applications[key] = made[key]!.applicationId;
    env.persons[key] = made[key]!.personId;
  }

  const candidate = async (key: string) => actorById(made[key]!.candidateUserId);
  const readAndSign = async (key: string, ackId: string, kind: string) => {
    const actor = await candidate(key);
    if (kind === 'undertaking') {
      await as(actor, (s) => prepareUndertaking(s, { ackId, disclosure: 'Nothing to disclose.' }));
      await makeDocuments();
    }
    await as(actor, (s) => openAcknowledgement(s, ackId, { store: getObjectStore() }));
    await as(actor, (s) =>
      signAcknowledgement(
        s,
        { ackId, signature: typed(JOINERS[key]!.name) },
        { store: getObjectStore() },
      ),
    );
  };

  // "screens": part-way, with each kind of state on it.
  const screens = made.screens!;
  await as(hr, (s) =>
    setArrangements(s, screens.joiningId, {
      place: 'Ahmedabad Branch, ground floor',
      time: '09:30',
      contactName: 'Kavita Demo-Rao',
    }),
  );
  await as(hr, (s) => assignBuddy(s, screens.joiningId, { personId: buddyPersonId }));
  const laptop = (await as(it, (s) => listMyTasks(s))).tasks.find(
    (x) => x.key === 'laptop' && x.joinerName === JOINERS.screens!.name,
  )!;
  await as(it, (s) => completeTask(s, laptop.id, { note: 'Laptop issued and tested.' }));
  const screensView = await as(hr, (s) => getJoiningView(s, screens.joiningId));
  const conduct = screensView.policies.find((p) => p.policyKey === 'code_of_conduct')!;
  await readAndSign('screens', conduct.id, conduct.kind);

  // "employee": converted all the way (the tasks, the policies, the report, the conversion).
  const e = made.employee!;
  const eView = await as(hr, (s) => getJoiningView(s, e.joiningId));
  for (const task of eView.tasks.filter((x) => x.status === 'open' && x.ownerKind !== 'joiner')) {
    await query(`update joining_tasks set assignee_user_id = $2 where id = $1`, [
      task.id,
      hr.userId,
    ]);
    await as(hr, (s) => completeTask(s, task.id));
  }
  for (const policy of eView.policies.filter((p) => p.status !== 'signed'))
    await readAndSign('employee', policy.id, policy.kind);
  await as(hr, (s) =>
    recordJoiningReport(
      s,
      e.joiningId,
      { reportedDate: dates.today, reportedTime: '09:30', place: 'Ahmedabad Branch' },
      { store: getObjectStore() },
    ),
  );
  await as(await candidate('employee'), (s) =>
    signJoiningReport(s, { signature: typed(JOINERS.employee!.name) }, { store: getObjectStore() }),
  );
  await as(approver, (s) => confirmJoiningReport(s, e.joiningId));
  const email = uniqueEmail('eshan');
  const prepared = await as(hr, (s) =>
    prepareConversion(s, e.joiningId, {
      workEmail: email,
      employmentType: 'permanent',
      // Left for later: the converted record of this joiner shows "still to be set".
      contribution: { mode: 'later' },
    }),
  );
  await as(approver, (s) => approveRequest(s, prepared.approvalRequestId));
  const [person] = await query<{ user_id: string }>(`select user_id from people where id = $1`, [
    e.personId,
  ]);
  const [job] = await query<{ id: string }>(`select id from employments where person_id = $1`, [
    e.personId,
  ]);
  const password = `Test-pass-${randomBytes(4).toString('hex')}-${randomBytes(4).toString('hex')}`;
  await setPassword(person!.user_id, password);
  env.employee = { employmentId: job!.id, email, password, userId: person!.user_id };
  await publishLetterTemplates();

  writeEnv(env);
  await closeJoiningDb();

  // Sessions: the employee (two-step verified through the API) and the candidates.
  const employeeContext = await browser.newContext(own(baseURL!));
  await enrolTotpViaApi(employeeContext.request, baseURL!, { email, password });
  await employeeContext.storageState({ path: JNG_EMPLOYEE_STATE });
  await employeeContext.close();
  for (const key of ['screens', 'flow', 'keyboard']) {
    const context = await browser.newContext(own(baseURL!));
    await signInCandidate(context, baseURL!, JOINERS[key]!.phone, { fixedPhone: true });
    await context.storageState({ path: jngCandidateState(key) });
    await context.close();
  }
  await closeOrgDb();

  // Warm the routes so the first real visit does not wait for compilation.
  const hrContext = await browser.newContext({ ...own(baseURL!), storageState: JNG_HR_STATE });
  const page = await hrContext.newPage();
  for (const path of [
    '/staff/joining',
    `/staff/joining/${env.joinings.screens}`,
    '/staff/joining/tasks',
    '/staff/joining/policies',
    '/staff/joining/settings',
    '/staff/people/probation',
    `/staff/people/probation/${env.employee.employmentId}`,
  ]) {
    await page.goto(path, { waitUntil: 'networkidle' });
  }
  await hrContext.close();
  const cContext = await browser.newContext({
    ...own(baseURL!),
    storageState: jngCandidateState('screens'),
  });
  const cPage = await cContext.newPage();
  for (const path of ['/candidate', '/candidate/welcome'])
    await cPage.goto(path, { waitUntil: 'networkidle' });
  await cContext.close();
  const eContext = await browser.newContext({ ...own(baseURL!), storageState: JNG_EMPLOYEE_STATE });
  const ePage = await eContext.newPage();
  await ePage.goto('/staff/welcome', { waitUntil: 'networkidle' });
  await eContext.close();
  void addDays;
  void restoreJoiningData;
});
