import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { eq } from '@solarhr/db/orm';
import { orgs, people, roleAssignments, rolePermissions, roles } from '@solarhr/db';
import { businessDate, provisionStaffUser, systemActor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { publicOpeningsOn } from '@solarhr/module-recruitment';
import { respondWith } from '../invite-route';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

/*
 * A staff login that holds no employee role and has no person record: an external committee member
 * (one permission, `confidential.case.read`) and a login whose roles were all taken away. Someone from
 * outside the company learns nothing about its staff from the navigation they are offered: every read
 * behind those entries is called and its answer checked by content (no person's name, no joiner, no
 * headcount, no team). A login linked to a current person, with no role either, is the control: it is
 * a colleague and does see this month's joiner.
 */

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();
const ID = '00000000-0000-4000-8000-000000000001';

describe.skipIf(!gate.available)('logins with no employee role and no person (database)', () => {
  let t: SeededTestDatabase;
  let names: string[];
  let joinerName: string;
  let external: string;
  let roleless: string;
  let colleague: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    const db = t.client.db;
    await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    const today = businessDate('Asia/Kolkata');
    // This month's joiner: one current person whose joining is today.
    const { rows } = await t.client.pool.query<{
      id: string;
      full_name: string;
      employment: string;
    }>(
      `select p.id, p.full_name, e.id as employment from people p
         join employments e on e.person_id = p.id and e.end_date is null
        where p.org_id = $1 and p.active order by p.full_name limit 2`,
      [t.orgId],
    );
    const [joiner, linked] = rows;
    joinerName = joiner!.full_name;
    await t.client.pool.query(`update employments set start_date = $2 where id = $1`, [
      joiner!.employment,
      today,
    ]);
    await t.client.pool.query(
      `update employment_details set date_of_joining = $2 where employment_id = $1`,
      [joiner!.employment, today],
    );
    names = (
      await db.select({ name: people.fullName }).from(people).where(eq(people.orgId, t.orgId))
    ).map((row) => row.name);

    const login = async (name: string) =>
      (
        await provisionStaffUser(db, systemActor(t.orgId), {
          name,
          email: `${name.toLowerCase().replace(/\W+/g, '.')}@demo.solarhr.test`,
          password: 'a long enough test password',
        })
      ).id;
    // The external committee member: a role holding one permission and nothing else.
    const [role] = await db
      .insert(roles)
      .values({ orgId: t.orgId, key: 'external_member_rl', name: 'External member (test)' })
      .returning({ id: roles.id });
    await db
      .insert(rolePermissions)
      .values({ orgId: t.orgId, roleId: role!.id, permission: 'confidential.case.read' });
    external = await login('Xavier Outside-Member');
    await db.insert(roleAssignments).values({
      orgId: t.orgId,
      userId: external,
      roleId: role!.id,
      scopeType: 'all',
      effectiveFrom: '2024-04-01',
    });
    roleless = await login('Yamini No-Roles');
    colleague = await login('Zubin Linked-Colleague');
    await db.update(people).set({ userId: colleague }).where(eq(people.id, linked!.id));
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.3.3.3' },
  });
  const sessionOf = (userId: string): SessionUser => ({
    userId,
    orgId: t.orgId,
    userType: 'staff',
    twoFactorEnabled: true,
  });
  const as = (userId: string) => createCaller(contextFor(sessionOf(userId)));

  /** Every person's name the database holds, if any appears in `value`. */
  const namesIn = (value: unknown) => {
    const text = JSON.stringify(value);
    return names.filter((name) => text.includes(name));
  };

  for (const [label, who] of [
    ['an external committee member', () => external],
    ['a login with no role', () => roleless],
  ] as const) {
    it(`tells ${label} nothing about the staff`, async () => {
      const c = as(who());
      const home = await c.home.get();
      expect(namesIn(home), 'home').toEqual([]);
      expect(home.organisation ?? null, 'home headcount').toBeNull();
      const organisation = await c.home.organisation();
      expect(organisation.joiners, 'joiners').toEqual([]);
      expect(organisation.headcount, 'headcount').toBeNull();
      expect(organisation.people, 'people search').toEqual({ search: false, open: false });
      expect(namesIn(organisation), 'organisation').toEqual([]);
      // Only what a signed-out visitor of the careers page sees.
      const published = await publicOpeningsOn(t.client.db, t.orgId);
      const publicSlugs = new Set(published.openings.map((o) => o.slug));
      for (const vacancy of organisation.vacancies)
        expect(publicSlugs.has(vacancy.slug), vacancy.slug).toBe(true);
      expect(await c.people.directory.list()).toEqual([]);
      expect(await c.people.directory.names()).toEqual([]);
      expect(await c.people.directory.search({ q: joinerName })).toEqual([]);
      // The people one may hand approvals to: nobody (it would list every staff login by name).
      for (const q of ['an', 'ar', 'ra', joinerName.slice(0, 3)])
        expect(await c.home.delegations.candidates({ q }), q).toEqual([]);
      expect(namesIn(await c.approvals.inbox.list()), 'inbox').toEqual([]);
      expect(namesIn(await c.notifications.list()), 'notifications').toEqual([]);
      // Refused or not found: never a calendar file.
      expect([403, 404]).toContain(
        (await respondWith(contextFor(sessionOf(who())), ID, 'staff')).status,
      );
      const nav = await c.home.nav();
      expect(nav.entries).not.toContain('company');
      expect(nav.entries).not.toContain('team');
      expect(nav.entries).not.toContain('directory');
      expect(nav.entries).toEqual(
        expect.arrayContaining(['home', 'approvals', 'security', 'my-access']),
      );
    });
  }

  for (const [label, who] of [
    ['an external committee member', () => external],
    ['a login with no role', () => roleless],
  ] as const) {
    it(`keeps company set-up, entity bank details and registrations from ${label}`, async () => {
      const c = as(who());
      const refused = async (call: Promise<unknown>) => {
        try {
          await call;
          return 'OK';
        } catch (error) {
          return error instanceof TRPCError ? error.code : String(error);
        }
      };
      const dhe = t.id('entity:DHE');
      const place = t.id('location:PUN-HO');
      const calls: Record<string, () => Promise<unknown>> = {
        'entities list': () => c.org.entities.list(),
        'bank accounts': () => c.org.bankAccounts.list(),
        'entity record': () => c.company.entities.get({ id: dhe }),
        'entity changes': () => c.company.entities.changes(),
        'entity close check': () =>
          c.company.entities.closeCheck({ id: dhe, closedOn: '2025-01-01' }),
        'entity proposal': () => c.company.entities.propose({ kind: 'delete', entityId: dhe }),
        'PAN reveal': () => c.company.entities.revealPan({ id: dhe, reason: 'looking' }),
        'location record': () => c.company.locations.get({ id: place }),
        'location changes': () => c.company.locations.changes(),
        'location close check': () =>
          c.company.locations.closeCheck({
            id: place,
            closedOn: '2025-01-01',
          }),
        'location proposal': () =>
          c.company.locations.propose({ kind: 'delete', locationId: place }),
        limits: () => c.company.limits.list(),
        'limit changes': () => c.company.limits.changes(),
        'limit proposal': () => c.company.limits.propose({ slot: 'leave_hr_days', value: 3 }),
        'document type changes': () => c.company.documentTypes.changes(),
        'document type proposal': () =>
          c.company.documentTypes.propose({
            kind: 'delete',
            key: 'identity_proof',
          }),
        'document type permissions': () => c.documents.types.readPermissions(),
        'who could approve': () => c.company.approvers(),
      };
      for (const [name, call] of Object.entries(calls)) {
        expect(await refused(call()), name).toBe('FORBIDDEN');
      }
      // A change by its id is not found or refused, never read.
      expect(['FORBIDDEN', 'NOT_FOUND']).toContain(
        await refused(c.company.changes.get({ id: ID })),
      );
      const nav = await c.home.nav();
      expect(nav.entries).not.toContain('company-setup');
    });
  }

  for (const [label, who] of [
    ['an external committee member', () => external],
    ['a login with no role', () => roleless],
  ] as const) {
    it(`keeps go-live, backup and incentives from ${label}: every call refused, nothing changed`, async () => {
      const c = as(who());
      const watched = [
        'go_live_batches',
        'backup_runs',
        'backup_settings',
        'backup_document_objects',
        'incentive_schemes',
        'incentive_inputs',
        'incentive_cycles',
        'incentive_statements',
      ];
      const counts = async () =>
        Promise.all(
          watched.map(
            async (table) =>
              (await t.client.pool.query(`select count(*)::int as n from ${table}`)).rows[0]!.n,
          ),
        );
      const before = await counts();
      const paths = Object.keys(appRouter._def.procedures).filter((path) =>
        /^(goLive|backup|incentives)\./.test(path),
      );
      // Every procedure of the three routers is covered, including any added later.
      expect(paths.length).toBeGreaterThan(30);
      const refusals: string[] = [];
      for (const path of paths) {
        const procedure = path
          .split('.')
          .reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], c) as (
          input?: unknown,
        ) => Promise<unknown>;
        try {
          await procedure({});
          refusals.push(`${path} answered`);
        } catch (error) {
          if (!(error instanceof TRPCError && error.code === 'FORBIDDEN')) {
            refusals.push(`${path} -> ${error instanceof TRPCError ? error.code : String(error)}`);
          }
        }
      }
      expect(refusals).toEqual([]);
      expect(await counts()).toEqual(before);
      const nav = await c.home.nav();
      for (const entry of ['go-live', 'backup', 'incentives', 'my-incentives', 'team-incentives'])
        expect(nav.entries, entry).not.toContain(entry);
    });
  }

  it('shows a colleague (a login linked to a current person, no role) this month’s joiner, the Company entry and delegates', async () => {
    const c = as(colleague);
    const organisation = await c.home.organisation();
    expect(organisation.joiners.map((j) => j.name)).toContain(joinerName);
    // A colleague still picks a delegate by name.
    const delegates = await c.home.delegations.candidates({ q: 'Outside' });
    expect(delegates.map((d) => d.userId)).toContain(external);
    expect((await c.home.nav()).entries).toContain('company');
  });

  it('has people to look for, so the checks above can fail', () => {
    expect(names.length).toBeGreaterThan(3);
    expect(names).toContain(joinerName);
  });
});
