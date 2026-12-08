import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import { APPROVER_STATE, MAKER_STATE, MANAGER_STATE } from './env';
import {
  closeCompDb,
  linkLoginToSeat,
  removeEmergencyContacts,
  resetCompensationData,
  structureIdByCode,
} from './db';

/**
 * Starts the compensation browser tests from the demo seed (see playwright.config.ts): restores
 * the demo structure, grade mapping, pay and settings, signs in the HR administrator who makes
 * changes, a second one who approves them and a manager linked to the projects head's seat (POS-0011, not a seat other packages' browser tests link, so projects can run side by side),
 * and makes one invented draft that breaks the wage rule (for the screen checks). Sessions saved.
 */
setup('reset compensation data, sign in and prepare a draft', async ({ browser, baseURL }) => {
  setup.setTimeout(300_000);
  await resetCompensationData();
  await removeEmergencyContacts('POS-0005');

  const maker = await browser.newContext({ baseURL: baseURL! });
  await signInAs(maker, baseURL!, 'Hana Demo-Maker', ['hr_admin']);
  await maker.storageState({ path: MAKER_STATE });
  // Created before anything is proposed, so they are assigned as an approver of it.
  const approver = await browser.newContext({ baseURL: baseURL! });
  await signInAs(approver, baseURL!, 'Priya Demo-Approver', ['hr_admin']);
  await approver.storageState({ path: APPROVER_STATE });
  await approver.close();

  const manager = await browser.newContext({ baseURL: baseURL! });
  const staff = await signInAs(manager, baseURL!, 'Tarun Demo-Joshi', ['hiring_manager']);
  await linkLoginToSeat(staff.id, 'POS-0011');
  await manager.storageState({ path: MANAGER_STATE });
  await manager.close();

  // An invented structure that breaks the wage rule (a small basic and a big house rent allowance).
  const read = async (response: Awaited<ReturnType<typeof maker.request.get>>, path: string) => {
    if (!response.ok()) throw new Error(`${path}: ${response.status()} ${await response.text()}`);
    return ((await response.json()) as { result: { data: unknown } }[])[0]!.result.data;
  };
  const call = async (path: string, input: unknown) =>
    read(await maker.request.post(`/api/trpc/${path}?batch=1`, { data: { 0: input } }), path);
  const get = async (path: string) =>
    read(
      await maker.request.get(`/api/trpc/${path}?batch=1&input=${encodeURIComponent('{}')}`),
      path,
    );
  await call('compensation.structures.create', { code: 'HEAVY', name: 'Heavy allowances' });
  const library = (await get('compensation.components.list')) as {
    code: string;
    revision: number;
    label: string;
    category: string;
    formula: string;
    eligibility: string | null;
    paid: boolean;
    taxable: boolean;
    prorate: boolean;
  }[];
  const pick = (code: string, formula?: string) => {
    const c = library.find((x) => x.code === code)!;
    return {
      code: c.code,
      revision: c.revision,
      label: c.label,
      category: c.category,
      formula: formula ?? c.formula,
      eligibility: c.eligibility,
      paid: c.paid,
      taxable: c.taxable,
      prorate: c.prorate,
    };
  };
  const heavy = (await structureIdByCode('HEAVY')) as string;
  await call('compensation.structures.createDraft', {
    structureId: heavy,
    draft: {
      effectiveFrom: '2026-11-01',
      changeNote: 'Invented example that breaks the wage rule.',
      grades: ['L4'],
      levels: [],
      components: [
        pick('basic', 'round_rupee(annual_pay * 15% / 12)'),
        pick('hra', 'round_rupee(annual_pay * 55% / 12)'),
        pick('conveyance'),
        pick('mobile'),
        pick('special'),
      ],
    },
  });
  await maker.close();
  await closeOrgDb();
  await closeCompDb();
});
