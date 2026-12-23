import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { test as setup } from '@playwright/test';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  ADMIN_STATE,
  ASHA_STATE,
  BALA_STATE,
  CHAIR_STATE,
  DESK_STATE,
  EXTERNAL_STATE,
  HR_STATE,
  MEMBER_STATE,
  PEOPLE,
} from './env';
import { closeHelpDb, removeHelpData, seatCommittee } from './support';

/**
 * Starts the help desk browser tests from nothing of this package's: removes what an earlier run made
 * (found by the suffix of its invented names), signs in the people of the story (an employee, the person
 * she complains about, a help desk worker, an HR administrator and an administrator who sit outside the
 * committee, and the committee: a presiding member, a member and an external member who holds the
 * committee's permission and nothing else) and seats the committee on the Internal Committee the way a
 * real change is recorded (proposed by the administrator, decided by the HR administrator).
 */
const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup(
  'remove earlier data, sign in the people and seat the committee',
  async ({ browser, baseURL }) => {
    setup.setTimeout(300_000);
    mkdirSync(dirname(ASHA_STATE), { recursive: true });
    await removeHelpData();

    const staff: Record<string, { id: string }> = {};
    for (const [state, name, roles, key] of [
      [ASHA_STATE, PEOPLE.asha, ['employee'], 'asha'],
      [BALA_STATE, PEOPLE.bala, ['employee'], 'bala'],
      [DESK_STATE, PEOPLE.desk, ['hr_executive', 'employee'], 'desk'],
      [HR_STATE, PEOPLE.hr, ['hr_admin', 'employee'], 'hr'],
      [ADMIN_STATE, PEOPLE.admin, ['admin'], 'admin'],
      [CHAIR_STATE, PEOPLE.chair, ['employee'], 'chair'],
      [MEMBER_STATE, PEOPLE.member, ['employee'], 'member'],
      [EXTERNAL_STATE, PEOPLE.external, ['external_member'], 'external'],
    ] as const) {
      const context = await browser.newContext(own(baseURL!));
      staff[key] = await signInAs(context, baseURL!, name, [...roles]);
      await context.storageState({ path: state });
      await context.close();
    }
    await seatCommittee({
      proposedBy: staff.admin!.id,
      decidedBy: staff.hr!.id,
      members: [
        { userId: staff.chair!.id, role: 'presiding' },
        { userId: staff.member!.id, role: 'member' },
        { userId: staff.external!.id, role: 'external' },
      ],
    });
    await closeHelpDb();
    await closeOrgDb();
  },
);
