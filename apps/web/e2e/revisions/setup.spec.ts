import { test as setup, type BrowserContext } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  APPROVER_STATE,
  BASE_PAY,
  BUDGET,
  CYCLE_NAME,
  EMPLOYEE_STATE,
  HR_STATE,
  MANAGER_SEAT,
  MANAGER_STATE,
  SEAT,
} from './env';
import {
  closeCompDb,
  employmentIdBySeat,
  linkLoginToSeat,
  nextDay,
  orgTodayFromDb,
  resetCompensationData,
} from './db';

/**
 * Starts the revisions browser tests from the demo seed: restores the compensation data, signs in an
 * HR administrator who proposes, a second one who approves, the head of projects (linked to POS-0011)
 * who proposes increments for the team, and a login with no person record. Then gives the invented
 * site engineer (POS-0012, reports to the head of projects) pay, and opens one increment cycle that
 * takes effect tomorrow, so the revision of the story (today) comes before it.
 */
setup('reset compensation data, sign in and open a cycle', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  await resetCompensationData();

  const maker = await browser.newContext({ baseURL: baseURL! });
  await signInAs(maker, baseURL!, 'Hana Rev-Maker', ['hr_admin']);
  await maker.storageState({ path: HR_STATE });
  // Created before anything is proposed, so they are assigned as an approver of it.
  const approver = await browser.newContext({ baseURL: baseURL! });
  await signInAs(approver, baseURL!, 'Priya Rev-Approver', ['hr_admin']);
  await approver.storageState({ path: APPROVER_STATE });
  const manager = await browser.newContext({ baseURL: baseURL! });
  const head = await signInAs(manager, baseURL!, 'Tarun Rev-Joshi', ['hiring_manager']);
  await linkLoginToSeat(head.id, MANAGER_SEAT);
  await manager.storageState({ path: MANAGER_STATE });
  await manager.close();
  const employee = await browser.newContext({ baseURL: baseURL! });
  await signInAs(employee, baseURL!, 'Nita Rev-Employee', ['employee']);
  await employee.storageState({ path: EMPLOYEE_STATE });
  await employee.close();

  const call = async (context: BrowserContext, path: string, input: unknown) => {
    const response = await context.request.post(`/api/trpc/${path}?batch=1`, {
      data: { 0: input },
    });
    if (!response.ok()) throw new Error(`${path}: ${response.status()} ${await response.text()}`);
    return ((await response.json()) as { result: { data: Record<string, string> } }[])[0]!.result
      .data;
  };

  // Pay for the site engineer, approved by the second administrator.
  const pay = await call(maker, 'compensation.pay.propose', {
    employmentId: await employmentIdBySeat(SEAT),
    assignment: {
      annualPay: BASE_PAY,
      effectiveFrom: '2026-04-01',
      reason: 'joining',
      note: null,
    },
  });
  await call(approver, 'approvals.request.approve', { id: pay.approvalRequestId });

  // The cycle: it takes effect tomorrow, with a budget of ₹5,00,000.
  await call(maker, 'compensation.increments.open', {
    cycle: {
      name: CYCLE_NAME,
      effectiveFrom: nextDay(await orgTodayFromDb()),
      budget: BUDGET,
    },
  });
  await maker.close();
  await approver.close();
  await closeOrgDb();
  await closeCompDb();
});
