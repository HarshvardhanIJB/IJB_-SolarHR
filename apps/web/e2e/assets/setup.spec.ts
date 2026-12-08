import { randomBytes } from 'node:crypto';
import { test as setup } from '@playwright/test';
import {
  createAsset,
  issueHandover,
  listAssetTypes,
  reportProblem,
  saveKit,
  signHandover,
} from '@solarhr/module-assets';
import { getObjectStore } from '@solarhr/core/storage';
import { proposeMovement } from '@solarhr/module-movements';
import { requestMyChange } from '@solarhr/module-people';
import { closeOrgDb } from '../org/db';
import { signInAs } from '../org/session';
import {
  AST_APPROVER_STATE,
  AST_HOLDER_STATE,
  AST_HR_STATE,
  AST_KIT,
  AST_PEOPLE,
  AST_SEATS,
  AST_TAG,
  type AstRunEnv,
} from './env';
import {
  actorById,
  as,
  closeAstDb,
  makePerson,
  query,
  restoreAstData,
  today,
  writeEnv,
} from './support';

/*
 * Clean data of this package's own: five invented people on seats of their own, equipment and a
 * standard kit, and for the screens one employee with a signed handover, an open report, a change
 * request and a proposed promotion. The story and the keyboard check have their own people.
 */

const own = (baseURL: string) => {
  const [a, b, c] = randomBytes(3);
  return { baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.${a}.${b}.${(c! % 250) + 1}` } };
};

setup('make the people, the equipment and the sign-ins', async ({ browser, baseURL }) => {
  setup.setTimeout(600_000);
  await restoreAstData();

  const roles = {
    hr: ['hr_admin'],
    approver: ['hr_admin'],
    screens: ['employee'],
    story: ['employee'],
    keyboard: ['employee'],
  } as const;
  const states: Partial<Record<keyof typeof roles, string>> = {
    hr: AST_HR_STATE,
    approver: AST_APPROVER_STATE,
    story: AST_HOLDER_STATE,
  };
  const users = {} as Record<keyof typeof roles, string>;
  const persons = {} as AstRunEnv['persons'];
  for (const key of Object.keys(roles) as (keyof typeof roles)[]) {
    const context = await browser.newContext(own(baseURL!));
    const staff = await signInAs(context, baseURL!, AST_PEOPLE[key], [...roles[key]]);
    if (states[key]) await context.storageState({ path: states[key]! });
    await context.close();
    users[key] = staff.id;
    persons[key] = await makePerson({
      seatCode: AST_SEATS[key],
      title: key === 'hr' || key === 'approver' ? 'HR Partner' : 'Quality Engineer',
      fullName: AST_PEOPLE[key],
      userId: staff.id,
      email: `${key}.ast@demo.solarhr.test`,
    });
  }

  const hr = await actorById(users.hr);
  const holder = await actorById(users.screens);
  const store = getObjectStore();
  const types = await as(hr, (s) => listAssetTypes(s));
  const type = (code: string) => types.find((t) => t.code === code)!.id;

  // Bought a year before today, so the recovery figures do not move with the day they are run.
  const bought = `${Number(today().slice(0, 4)) - 1}${today().slice(4, 8)}01`;
  const stock: [string, string, number, string][] = [];
  for (let n = 1; n <= 3; n++) {
    stock.push([`${AST_TAG}-LT-${n}`, 'LAPTOP', 60000, 'Demo Notebook 14']);
    stock.push([`${AST_TAG}-PH-${n}`, 'PHONE', 20000, 'Demo Phone A5']);
  }
  const made: Record<string, string> = {};
  for (const [tag, code, rupees, name] of stock) {
    const asset = await as(hr, (s) =>
      createAsset(s, {
        typeId: type(code),
        tag,
        serialNo: `${tag}-SN`,
        name,
        purchaseDate: bought,
        purchaseValuePaise: String(rupees * 100),
      }),
    );
    made[tag] = asset.id;
  }
  const [grade] = await query<{ id: string }>(`select id from grades where code = 'L6' limit 1`);
  await as(hr, (s) =>
    saveKit(s, {
      name: AST_KIT,
      gradeId: grade!.id,
      items: [{ typeId: type('LAPTOP') }, { typeId: type('PHONE') }, { typeId: type('HELMET') }],
    }),
  );

  const handover = await as(hr, (s) =>
    issueHandover(
      s,
      {
        personId: persons.screens,
        items: [
          { typeId: type('LAPTOP'), assetId: made[`${AST_TAG}-LT-3`]! },
          { typeId: type('HELMET') },
        ],
      },
      { store },
    ),
  );
  await as(holder, (s) =>
    signHandover(
      s,
      { handoverId: handover.id, method: 'typed', typedName: AST_PEOPLE.screens },
      { store },
    ),
  );
  const [holding] = await query<{ id: string }>(
    `select id from asset_holdings where handover_id = $1 and asset_id is not null`,
    [handover.id],
  );
  await as(holder, (s) =>
    reportProblem(s, {
      holdingId: holding!.id,
      kind: 'damaged',
      occurredOn: today(),
      description: 'The screen has a crack along one corner',
    }),
  );
  const change = await as(holder, (s) =>
    requestMyChange(s, {
      section: 'address',
      values: {
        kind: 'current',
        line1: '18 New Demo Street',
        city: 'Pune',
        stateCode: 'MH',
        pincode: '411045',
      },
      note: 'Moved last week',
    }),
  );
  const move = await as(hr, (s) =>
    proposeMovement(s, {
      personId: persons.screens,
      kind: 'redesignation',
      effectiveOn: today(),
      changes: { title: 'Quality Lead' },
      reason: 'Leads the site checks now',
    }),
  );
  writeEnv({
    today: today(),
    persons,
    screens: { assetId: made[`${AST_TAG}-LT-3`]!, changeId: change.id, moveId: move.id },
  });
  await closeAstDb();
  await closeOrgDb();
});
