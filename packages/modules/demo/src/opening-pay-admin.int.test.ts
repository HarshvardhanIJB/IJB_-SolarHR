import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { openingPayRecords, roleAssignments, roles, users } from '@solarhr/db';
import {
  findOrgIdBySlug,
  getEnv,
  hasPermission,
  loadActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import { getImportSpec } from '@solarhr/core/excel';
import { databaseTestGate } from '@solarhr/core/testing';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import { SPEC_KEY, overview, personRecord, reviewBatch } from '@solarhr/module-opening-pay';
import { setPayrollRunClockOverride } from '@solarhr/module-payroll-run';
import { releaseOn } from './story/release-on';

/*
 * The opening pay screens as the demo's administrator meets them after a full release, with the
 * roles that sign-in really has: the administrator holds every permission and not the salary reveal,
 * so these screens give names and months and no amount. What the administrator may see elsewhere in
 * payroll is not this test's subject.
 */

const gate = await databaseTestGate();
const DAY = '2026-12-15';

/** Every text and number anywhere in what a service returned. */
function leaves(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (typeof value === 'object') return Object.values(value).flatMap(leaves);
  return [String(value)];
}

describe.skipIf(!gate.available)('opening pay and the demo administrator', () => {
  let t: TestDatabase;
  let admin: Actor;
  let payroll: Actor;
  let personId: string;
  let batchId: string;
  /** Amounts the figures on record hold, in paise: large enough to be told apart from anything. */
  let amounts: string[];

  const actor = async (key: string) => {
    const [user] = await t.client.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, `${key}@demo.solarhr.test`));
    const orgId = await findOrgIdBySlug(t.client.db, getEnv().AUTH_ORG_SLUG);
    return loadActor(t.client.db, { orgId, userId: user!.id, on: DAY });
  };

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL, { migrate: false });
    const release = releaseOn(t.url, DAY);
    expect(release.status, release.out.slice(-4000)).toBe(0);
    setPayrollRunClockOverride(() => new Date(`${DAY}T06:30:00Z`));
    admin = await actor('admin');
    payroll = await actor('payroll');
    const [record] = await t.client.db
      .select()
      .from(openingPayRecords)
      .where(and(eq(openingPayRecords.status, 'approved'), eq(openingPayRecords.kind, 'figures')));
    expect(record, 'the story brought figures in').toBeDefined();
    personId = record!.personId;
    batchId = record!.batchId;
    // What payroll reads, so that the refusals below are about figures that are really there.
    const full = await withScope(t.client.db, payroll, (s) => personRecord(s, personId));
    amounts = full.versions
      .flatMap((v) => v.months.flatMap((m) => [m.taxable, m.gross, m.basic, m.hra]))
      .filter((a) => a.length > 5);
    expect(amounts.length).toBeGreaterThan(0);
  }, 1_200_000);
  afterAll(async () => {
    setPayrollRunClockOverride(null);
    await t?.drop();
  });

  it('holds the administrator and employee roles, neither of which may reveal salary', async () => {
    const held = await t.client.db
      .select({ key: roles.key })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(eq(roleAssignments.userId, admin.userId!));
    expect(held.map((r) => r.key).sort()).toEqual(['admin', 'employee']);
    expect(hasPermission(admin, 'opening_pay.figures.read')).toBe(true);
    expect(hasPermission(admin, 'sensitive.salary.reveal')).toBe(false);
  });

  it('lists names and months, and no amount', async () => {
    const view = await withScope(t.client.db, admin, (s) => overview(s));
    const person = view.people.find((p) => p.personId === personId)!;
    expect(person.name).toBeTruthy();
    expect(person.months.length).toBeGreaterThan(0);
    expect(view.canPrepare).toBe(false);
    expect(view.canSetTolerance).toBe(false);
    for (const row of view.people)
      expect(Object.keys(row).sort()).toEqual(
        [
          'confirm',
          'employeeCode',
          'missing',
          'months',
          'name',
          'personId',
          'self',
          'state',
          'version',
        ].sort(),
      );
    const said = new Set(leaves(view));
    expect(amounts.filter((a) => said.has(a))).toEqual([]);
  });

  it('refuses one person’s figures, their versions and an import’s review', async () => {
    await expect(withScope(t.client.db, admin, (s) => personRecord(s, personId))).rejects.toThrow(
      'errors.core.accessDenied',
    );
    await expect(withScope(t.client.db, admin, (s) => reviewBatch(s, batchId))).rejects.toThrow(
      'errors.core.accessDenied',
    );
    // There is no export: the template is not one of the kit's imports.
    expect(() => getImportSpec(SPEC_KEY)).toThrow('errors.excel.unknownSpec');
  });

  it('reads only sealed text from the table itself', async () => {
    const rows = await withScope(t.client.db, admin, (s) => s.tx.select().from(openingPayRecords));
    const sealed = rows.filter((r) => r.dataEnc !== null);
    expect(sealed.length).toBeGreaterThan(0);
    for (const row of sealed) {
      expect(() => JSON.parse(row.dataEnc!) as unknown).toThrow();
      expect(amounts.filter((a) => row.dataEnc!.includes(a))).toEqual([]);
    }
    const said = new Set(leaves(rows));
    expect(amounts.filter((a) => said.has(a))).toEqual([]);
  });
});
