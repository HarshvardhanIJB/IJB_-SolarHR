import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull, sql } from '@solarhr/db/orm';
import { orgs, roleAssignments, roles, users } from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../../testing';
import { businessDate, loadActor, systemActor } from '../../access/actor';
import { withScope, type ScopedSession } from '../../access/scope';
import { approveRequest } from '../../approvals/engine';
import {
  changeExitAccess,
  isOnlyAdministrator,
  provisionStaffUser,
  type RoleSpec,
} from '../provision';
import {
  appointFirstAdministrator,
  firstAppointmentState,
  proposeRoleGrant,
  proposeRoleRemoval,
} from './index';

/*
 * The organisation's administrators, on a database of their own (each test leaves the administrators
 * as the next one needs them): "first administrator, once" decided from a mark that is never
 * cleared, and never leaving the organisation without an administrator, also when two changes are
 * made at the same moment (two real transactions).
 */

const gate = await databaseTestGate();

const FORMER: RoleSpec = {
  key: 'former_employee_admins_test',
  name: 'Former employee (test)',
  description: 'Own documents only.',
  permissions: [['core.department.read', null]],
};

describe.skipIf(!gate.available)('administrators (database)', () => {
  let t: SeededTestDatabase;
  let seq = 0;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 300_000);
  afterAll(() => t?.drop());

  const db = () => t.client.db;
  const key = (k: string) => t.userId(k);
  const today = () => businessDate('Asia/Kolkata');
  const yesterday = () => {
    const d = new Date(`${today()}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  };
  const as = async <R>(userId: string, work: (s: ScopedSession) => Promise<R>): Promise<R> =>
    withScope(db(), await loadActor(db(), { orgId: t.orgId, userId }), work);

  /** A staff login with a password and an enrolled second factor (may be given any role). */
  async function enrolled(name: string): Promise<string> {
    seq += 1;
    const { id } = await provisionStaffUser(db(), systemActor(t.orgId), {
      name,
      email: `admins-test-${seq}@demo.solarhr.test`,
      password: 'a long enough test password',
    });
    await db().update(users).set({ twoFactorEnabled: true }).where(eq(users.id, id));
    return id;
  }

  /** Users holding an open administrator role today. */
  async function administrators(): Promise<string[]> {
    const rows = await db()
      .select({ userId: roleAssignments.userId })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .innerJoin(users, eq(users.id, roleAssignments.userId))
      .where(
        and(
          eq(roles.key, 'admin'),
          eq(users.status, 'active'),
          sql`${roleAssignments.effectiveFrom} <= ${today()}::date`,
          sql`(${roleAssignments.effectiveTo} is null or ${roleAssignments.effectiveTo} >= ${today()}::date)`,
        ),
      );
    return [...new Set(rows.map((r) => r.userId))].sort();
  }

  async function adminAssignment(userId: string): Promise<string> {
    const [row] = await db()
      .select({ id: roleAssignments.id })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(
        and(
          eq(roleAssignments.userId, userId),
          eq(roles.key, 'admin'),
          isNull(roleAssignments.effectiveTo),
        ),
      );
    return row!.id;
  }

  /** A second administrator the two-person way: the administrator proposes, the director approves. */
  async function grantAdministrator(userId: string) {
    const grant = await as(key('admin'), (s) =>
      proposeRoleGrant(s, { userId, roleKey: 'admin', scope: { scopeType: 'all' } }),
    );
    await as(key('director'), (s) => approveRequest(s, grant.approvalRequestId!));
  }

  async function mark(): Promise<Date | null> {
    const [org] = await db()
      .select({ at: orgs.firstAppointmentAt })
      .from(orgs)
      .where(eq(orgs.id, t.orgId));
    return org!.at;
  }

  /**
   * Test set-up only: an organisation that never had a second administrator. The mark is kept by a
   * trigger for every role, so the set-up switches it off (the owner may) for this one statement.
   */
  const forgetMark = () =>
    db().transaction(async (tx) => {
      await tx.execute(sql`alter table orgs disable trigger orgs_first_appointment_kept`);
      await tx.update(orgs).set({ firstAppointmentAt: null }).where(eq(orgs.id, t.orgId));
      await tx.execute(sql`alter table orgs enable trigger orgs_first_appointment_kept`);
    });

  const exit = (userId: string) =>
    withScope(db(), systemActor(t.orgId), (s) =>
      changeExitAccess(s.tx, systemActor(t.orgId), {
        mode: 'leave',
        userId,
        lastWorkingDay: yesterday(),
        formerRole: FORMER,
        accessUntil: null,
      }),
    );

  it('starts with one administrator and the first appointment open', async () => {
    expect(await administrators()).toEqual([key('admin')]);
    expect(await mark()).toBeNull();
    expect((await as(key('admin'), (s) => firstAppointmentState(s))).available).toBe(true);
  });

  it('never opens the alone appointment again after a second administrator by the two-person route was removed', async () => {
    const second = await enrolled('Abha Second-By-Two');
    await grantAdministrator(second);
    expect(await mark()).not.toBeNull();
    const removal = await as(key('admin'), async (s) =>
      proposeRoleRemoval(s, { userId: second, assignmentId: await adminAssignment(second) }),
    );
    await as(key('director'), (s) => approveRequest(s, removal.approvalRequestId!));
    // One administrator again (the same-day removal deleted the row), and the mark stays.
    expect(await administrators()).toEqual([key('admin')]);
    expect(await mark()).not.toBeNull();
    const state = await as(key('admin'), (s) => firstAppointmentState(s));
    expect(state.available).toBe(false);
    const someone = await enrolled('Bina Would-Be-Admin');
    await expect(
      as(key('admin'), (s) => appointFirstAdministrator(s, someone)),
    ).rejects.toMatchObject({ code: 'errors.access.firstAppointmentDone' });
  });

  it('keeps the mark: nobody can clear or move it, not the application and not the owner', async () => {
    expect(await mark()).not.toBeNull();
    const refusal = async (work: Promise<unknown>) => {
      try {
        await work;
        return 'not refused';
      } catch (error) {
        let text = '';
        for (
          let cur: unknown = error;
          cur instanceof Error;
          cur = (cur as { cause?: unknown }).cause
        )
          text += `${cur.message}\n`;
        return text;
      }
    };
    expect(
      await refusal(
        as(key('admin'), (s) =>
          s.tx.execute(sql`update orgs set first_appointment_at = null where id = ${t.orgId}`),
        ),
      ),
    ).toMatch(/never changed once set/);
    expect(
      await refusal(
        db().update(orgs).set({ firstAppointmentAt: new Date() }).where(eq(orgs.id, t.orgId)),
      ),
    ).toMatch(/never changed once set/);
    expect(await mark()).not.toBeNull();
  });

  it('never opens it again after the second administrator left by an exit', async () => {
    await forgetMark();
    const second = await enrolled('Chaya Second-Then-Left');
    await grantAdministrator(second);
    expect(await mark()).not.toBeNull();
    await exit(second);
    expect(await administrators()).toEqual([key('admin')]);
    const someone = await enrolled('Deep Would-Be-Admin');
    await expect(
      as(key('admin'), (s) => appointFirstAdministrator(s, someone)),
    ).rejects.toMatchObject({ code: 'errors.access.firstAppointmentDone' });
  });

  it('makes the first appointment once when it is made in two tabs at the same moment', async () => {
    await forgetMark();
    const [one, two] = [await enrolled('Esha Tab-One'), await enrolled('Faiz Tab-Two')];
    const results = await Promise.allSettled([
      as(key('admin'), (s) => appointFirstAdministrator(s, one)),
      as(key('admin'), (s) => appointFirstAdministrator(s, two)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(
      (results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason,
    ).toMatchObject({ code: 'errors.access.firstAppointmentDone' });
    expect((await administrators()).length).toBe(2);
  });

  it('counts only an open-ended administrator as a successor, so no exit leaves only one whose role ends', async () => {
    const [other] = (await administrators()).filter((id) => id !== key('admin'));
    // The seeded administrator's role is due to end: they are no successor for `other`.
    await db()
      .update(roleAssignments)
      .set({ effectiveTo: '2099-12-31' })
      .where(eq(roleAssignments.id, await adminAssignment(key('admin'))));
    try {
      expect(await isOnlyAdministrator(db(), t.orgId, other!, today())).toBe(true);
      await expect(exit(other!)).rejects.toMatchObject({ code: 'errors.core.onlyAdministrator' });
      expect(await administrators()).toContain(other);
    } finally {
      await db()
        .update(roleAssignments)
        .set({ effectiveTo: null })
        .where(
          and(
            eq(roleAssignments.userId, key('admin')),
            eq(roleAssignments.roleId, t.id('role:admin')),
          ),
        );
    }
  });

  it('lets only one of an exit and a removal of the two administrators, at the same moment, through', async () => {
    const [other] = (await administrators()).filter((id) => id !== key('admin'));
    const removal = await as(other!, async (s) =>
      proposeRoleRemoval(s, {
        userId: key('admin'),
        assignmentId: await adminAssignment(key('admin')),
      }),
    );
    const results = await Promise.allSettled([
      exit(other!),
      as(key('director'), (s) => approveRequest(s, removal.approvalRequestId!)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const reason = (results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason;
    expect(['errors.core.onlyAdministrator', 'errors.access.lastAdministrator']).toContain(
      (reason as { code?: string }).code,
    );
    expect((await administrators()).length).toBe(1);
  });
});
