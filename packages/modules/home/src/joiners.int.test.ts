import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withScope, type Actor, type Grant } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { FORMER_ROLE_GRANTS } from '@solarhr/module-offboarding';
import { addEmployeeLogin, grantRole, ist, pinClocks, seedHomeForTest } from './testing';
import { loadOrganisation } from './index';

/*
 * Database tests: who has joined is for everyone in the organisation, four things each and no more
 * (name, job title, department, joining date); somebody who has left sees nobody. The invented
 * person in seat POS-0007 joins on 2 November 2026; "today" is pinned to the 6th.
 */

const gate = await databaseTestGate();
const NOW = ist('2026-11-06', '10:00');
const JOINED = '2026-11-02';
const FIELDS = ['department', 'joiningDate', 'name', 'title'];

const grant = (permission: string, scopeType: Grant['scopeType'] = 'all'): Grant => ({
  permission,
  scopeType,
  scopeRef: null,
  departmentIds: [],
  roleKey: 'test',
});

describe.skipIf(!gate.available)('new joiners on the Company page (database)', () => {
  let t: SeededTestDatabase;
  let joinerName: string;
  let employee: Actor;

  const joinersFor = (actor: Actor) =>
    withScope(t.client.db, actor, (s) => loadOrganisation(s, { db: t.client.db, now: NOW })).then(
      (data) => data.joiners,
    );
  const setEmployment = (personId: string, sql: string, values: unknown[]) =>
    t.client.pool.query(`update employments set ${sql} where person_id = $1`, [
      personId,
      ...values,
    ]);

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHomeForTest(t);
    pinClocks(() => NOW);
    const joiner = t.id('person:POS-0007');
    await setEmployment(joiner, 'start_date = $2', [JOINED]);
    await t.client.pool.query(
      `update employment_details set date_of_joining = $2
        where employment_id in (select id from employments where person_id = $1)`,
      [joiner, JOINED],
    );
    const { rows } = await t.client.pool.query<{ full_name: string }>(
      'select full_name from people where id = $1',
      [joiner],
    );
    joinerName = rows[0]!.full_name;
    employee = await grantRole(t, 'employee', 'employee');
  }, 300_000);
  afterAll(() => {
    pinClocks(null);
    return t?.drop();
  });

  it('shows the joiner to every kind of staff member, with those four fields and no more', async () => {
    // By what they hold, not by role name: an employee (their own record only), an interviewer (no
    // people permission at all), IT support and office administration (the register and their own
    // record), a manager (their line) and HR.
    const viewers: [string, Actor][] = [
      ['employee', employee],
      ['interviewer', { ...employee, grants: [grant('recruitment.interview.participate')] }],
      [
        'asset register holder',
        {
          ...employee,
          grants: [grant('assets.register.read'), grant('people.profile.read', 'self')],
        },
      ],
      ['manager', await grantRole(t, 'manager', 'hiring_manager', { type: 'all' })],
      ['HR', await t.actor('hradmin')],
    ];
    for (const [label, viewer] of viewers) {
      const joiners = await joinersFor(viewer);
      const found = joiners.find((j) => j.name === joinerName);
      expect(found, label).toBeDefined();
      expect(Object.keys(found!).sort(), label).toEqual(FIELDS);
      expect(found!.joiningDate, label).toBe(JOINED);
    }
  });

  it('shows somebody who has left nobody', async () => {
    const former = await addEmployeeLogin(t, {
      name: 'Gone Demo-Test',
      personId: t.id('person:POS-0008'),
    });
    await setEmployment(t.id('person:POS-0008'), 'start_date = $2, end_date = $3', [
      '2025-01-01',
      '2026-10-31',
    ]);
    const asFormer: Actor = {
      ...former,
      grants: FORMER_ROLE_GRANTS.map((permission) => grant(permission, 'self')),
    };
    expect(await joinersFor(asFormer)).toEqual([]);
    // Even with an employee's permissions left on the login, an ended employment sees nobody new.
    expect((await joinersFor(former)).filter((j) => j.name === joinerName)).toEqual([]);
  });

  it('does not show a joining that has not taken effect to someone who could not see the person', async () => {
    const joiner = t.id('person:POS-0007');
    await setEmployment(joiner, 'start_date = $2', ['2026-11-20']);
    await t.client.pool.query(
      `update employment_details set date_of_joining = '2026-11-20'
        where employment_id in (select id from employments where person_id = $1)`,
      [joiner],
    );
    expect((await joinersFor(employee)).filter((j) => j.name === joinerName)).toEqual([]);
  });
});
