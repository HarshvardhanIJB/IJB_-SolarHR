import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { eq } from '@solarhr/db/orm';
import { orgs, people, roleAssignments, rolePermissions, roles } from '@solarhr/db';
import {
  businessDate,
  getFieldCipher,
  hasDelegationPartyRule,
  hasPermission,
  loadActor,
  provisionStaffUser,
  sealSensitive,
  systemActor,
  withScope,
  type Actor,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { raiseMatter } from '@solarhr/module-helpdesk';
import { addLogin, seatMember } from '@solarhr/module-helpdesk/testing';
import { seedHomeForTest } from '@solarhr/module-home/testing';
import { publicOpeningsOn } from '@solarhr/module-recruitment';
import { respondWith } from '../invite-route';
import { createCallerFactory, type Context, type ProcedureMeta, type SessionUser } from '../trpc';
import { appRouter } from './_app';
import { OPEN_PROCEDURES, type OpenProcedure } from './open-procedures';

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
    // A colleague picks a delegate by name among colleagues: never somebody from outside, who could
    // then decide the colleague's approvals.
    const outsiders = await c.home.delegations.candidates({ q: 'Outside' });
    expect(outsiders.map((d) => d.userId)).not.toContain(external);
    const noRoles = await c.home.delegations.candidates({ q: 'Yamini' });
    expect(noRoles.map((d) => d.userId)).not.toContain(roleless);
    // The control: another colleague (a seeded login with a current employment) is still found.
    const { rows } = await t.client.pool.query<{ id: string; name: string }>(
      `select u.id, u.name from users u
         join people p on p.user_id = u.id and p.org_id = u.org_id
         join employments e on e.person_id = p.id and e.end_date is null
        where u.org_id = $1 and u.id <> $2 and u.status = 'active' and u.user_type = 'staff'
        order by u.name limit 1`,
      [t.orgId, colleague],
    );
    const other = rows[0]!;
    const delegates = await c.home.delegations.candidates({ q: other.name.split(' ')[0]! });
    expect(delegates.map((d) => d.userId)).toContain(other.id);
    expect((await c.home.nav()).entries).toContain('company');
  });

  it('has people to look for, so the checks above can fail', () => {
    expect(names.length).toBeGreaterThan(3);
    expect(names).toContain(joinerName);
  });
});

/*
 * Every procedure of the application, called as the same two kinds of login on a database that holds
 * the whole demo company (docs/handoffs/role-less-audit.md has the reading this proves).
 *
 * Nothing here is written per procedure. The procedures come from the router; the smallest input each
 * accepts is built from its own input schema; a procedure is "guarded" when it records the permissions
 * it asks for (`ProcedureMeta`), and otherwise must be listed in `open-procedures.ts`. So a procedure
 * added tomorrow is called and judged too, and one added without a permission fails the guard
 * below (which needs no database) until somebody says, on its line in that file, what stands between its caller and other
 * people's data.
 *
 * Each call is made with an identifier nobody has and again with identifiers of real records (a
 * person, a login, an exit case, whatever the demo company holds), because a read that hides nothing
 * looks the same as one that hides everything until it is asked for something that exists.
 */

type Outcome = { ok: true; value: unknown } | { ok: false; code: string; message: string };

interface Procedure {
  path: string;
  mutation: boolean;
  inputs: readonly unknown[];
  /** The permissions it asks for before reading its input; null when it asks for none. */
  permissions: readonly string[] | null;
  kind: OpenProcedure | undefined;
}

const procedures = (): Procedure[] =>
  Object.entries(appRouter._def.procedures as Record<string, unknown>).map(([path, procedure]) => {
    const def = (procedure as { _def: { type?: string; inputs?: unknown[]; meta?: ProcedureMeta } })
      ._def;
    return {
      path,
      // A read sent by POST (`writesNothing`) is judged as the read it is: its answer is searched for
      // other people's records, and the check that no table changed covers its word.
      mutation: def.type === 'mutation' && !def.meta?.writesNothing,
      inputs: def.inputs ?? [],
      permissions: def.meta?.permissions ?? null,
      kind: OPEN_PROCEDURES[path],
    };
  });

// ── the smallest input a schema accepts ─────────────────────────────────────────────────────────

const OMIT = Symbol('omit');
/** A second identifier nobody has, to tell which fields of an input are not a person's or a login's. */
const OTHER_ID = '00000000-0000-4000-8000-000000000002';

interface SchemaDef {
  type?: string;
  format?: string;
  innerType?: unknown;
  in?: unknown;
  shape?: Record<string, unknown>;
  element?: unknown;
  options?: unknown[];
  entries?: Record<string, unknown>;
  values?: unknown[];
  items?: unknown[];
  left?: unknown;
  right?: unknown;
  getter?: () => unknown;
}

const defOf = (schema: unknown): SchemaDef => {
  const s = schema as { _zod?: { def?: SchemaDef }; def?: SchemaDef; _def?: SchemaDef } | null;
  return s?._zod?.def ?? s?.def ?? s?._def ?? {};
};

const accepts = (schema: unknown, value: unknown): boolean => {
  try {
    return (schema as { safeParse: (v: unknown) => { success: boolean } }).safeParse(value).success;
  } catch {
    return false;
  }
};

/** What fills the identifiers and the search text of one call. */
interface Fill {
  id: (key: string) => string;
  search: string;
}

const SEARCH_KEY = /^(q|query|search|term)$/i;
const PERSON_KEY = /person/i;
const LOGIN_KEY = /user|delegate/i;
const TEXTS = [
  'Audit probe',
  '2026-01-15',
  '2026-01',
  '09:30',
  '100',
  'probe@example.test',
  '+919000000000',
  'AB',
  'A',
  'ABCDE1234F',
  'Audit probe text, long enough for any rule about a minimum length.',
  'x'.repeat(24),
  'https://example.test/',
  '/staff/home',
  'AAAA',
  '2026-01-15T09:30:00.000Z',
  '2026',
  '123456',
  '9000000000',
  'audit-probe',
  'audit_probe',
  'ABCD0123456',
  '#aabbcc',
  'A1',
  'a',
  '1',
  '0',
  '',
];
const NUMBERS = [1, 0, 2026, 10, 100, 12, 2000, 50, 1000, 0.5, -1];

function text(schema: unknown, key: string, fill: Fill): string {
  const identifier =
    defOf(schema).format === 'uuid' || (accepts(schema, ID) && !accepts(schema, 'not an id'));
  if (identifier) return fill.id(key);
  const candidates = [...(SEARCH_KEY.test(key) ? [fill.search] : []), ...TEXTS];
  return candidates.find((candidate) => accepts(schema, candidate)) ?? 'Audit probe';
}

/**
 * The smallest value a schema accepts: optional fields are left out, unless `every` asks for all.
 */
function smallest(schema: unknown, key: string, fill: Fill, every = false): unknown {
  const def = defOf(schema);
  const firstOf = (candidates: readonly unknown[]) => candidates.find((c) => accepts(schema, c));
  switch (def.type) {
    case 'optional':
    case 'default':
    case 'prefault':
    case 'catch':
      return every && def.innerType ? smallest(def.innerType, key, fill, every) : OMIT;
    case 'undefined':
    case 'void':
      return OMIT;
    case 'nullable': {
      const inner = smallest(def.innerType, key, fill, every);
      return inner === OMIT ? null : inner;
    }
    case 'nonoptional':
    case 'readonly':
      return smallest(def.innerType, key, fill, every);
    case 'pipe':
      return smallest(def.in, key, fill, every);
    case 'lazy':
      return smallest(def.getter?.(), key, fill, every);
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [name, sub] of Object.entries(def.shape ?? {})) {
        const value = smallest(sub, name, fill, every);
        if (value !== OMIT) out[name] = value;
      }
      return out;
    }
    case 'array': {
      const item = smallest(def.element, key, fill, every);
      return item !== OMIT && accepts(schema, [item]) ? [item] : [];
    }
    case 'tuple':
      return (def.items ?? []).map((item) => smallest(item, key, fill, every));
    case 'intersection':
      return {
        ...(smallest(def.left, key, fill, every) as object),
        ...(smallest(def.right, key, fill, every) as object),
      };
    case 'union': {
      for (const option of def.options ?? []) {
        const value = smallest(option, key, fill, every);
        if (value !== OMIT && accepts(schema, value)) return value;
      }
      return firstOf([...TEXTS, ...NUMBERS, {}, [], null]) ?? OMIT;
    }
    case 'record':
    case 'any':
    case 'unknown':
      return {};
    case 'enum':
      return Object.values(def.entries ?? {})[0];
    case 'literal':
      return (def.values ?? [])[0];
    case 'boolean':
      return false;
    case 'null':
      return null;
    case 'date':
      return new Date('2026-01-15T04:00:00.000Z');
    case 'bigint':
      return 1n;
    case 'number':
    case 'int':
      return firstOf(NUMBERS) ?? 1;
    case 'string':
    case 'template_literal':
      return text(schema, key, fill);
    default:
      // A kind of schema this walker does not know: whatever the schema itself accepts.
      return firstOf([{}, fill.id(key), ...TEXTS, ...NUMBERS, [], false, null]) ?? {};
  }
}

/**
 * What one parser of a procedure accepts: the smallest value, or, where a rule over several optional
 * fields refuses that ("either an existing seat or a new one"), the smallest value with one optional
 * field added, or with all of them. Undefined when none of these is accepted.
 */
function accepted(parser: unknown, fill: Fill): { value: unknown } | undefined {
  const least = smallest(parser, '', fill);
  const tries: unknown[] = [least === OMIT ? undefined : least];
  const def = defOf(parser);
  if (def.type === 'object' && typeof least === 'object' && least !== null) {
    for (const [name, sub] of Object.entries(def.shape ?? {})) {
      if (name in least) continue;
      const value = smallest(sub, name, fill, true);
      if (value !== OMIT) tries.push({ ...least, [name]: value });
    }
  }
  const all = smallest(parser, '', fill, true);
  tries.push(all === OMIT ? undefined : all);
  for (const value of tries) if (accepts(parser, value)) return { value };
  return undefined;
}

/** The input of one call, and whether the procedure's own schema accepts it. */
function inputFor(procedure: Procedure, fill: Fill): { input: unknown; valid: boolean } {
  let input: unknown = undefined;
  let valid = true;
  for (const parser of procedure.inputs) {
    const found = accepted(parser, fill);
    if (!found) valid = false;
    const part = found ? found.value : undefined;
    if (part === undefined) continue;
    const both = typeof part === 'object' && part !== null && typeof input === 'object' && input;
    input = both ? { ...(input as object), ...(part as object) } : part;
  }
  return { input, valid: valid && procedure.inputs.every((parser) => accepts(parser, input)) };
}

// ── calling, and reading what came back ──────────────────────────────────────────────────────────

async function invoke(caller: unknown, path: string, input: unknown): Promise<Outcome> {
  const names = path.split('.');
  let target = caller as Record<string, unknown>;
  for (const name of names.slice(0, -1)) target = target[name] as Record<string, unknown>;
  try {
    const procedure = target[names[names.length - 1]!] as (input?: unknown) => Promise<unknown>;
    return { ok: true, value: await procedure(input) };
  } catch (error) {
    if (error instanceof TRPCError) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'THROWN', message: String(error) };
  }
}

const answer = (outcome: Outcome) => (outcome.ok ? 'OK' : `${outcome.code} ${outcome.message}`);
const asText = (value: unknown): string =>
  JSON.stringify(value ?? null, (_key, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v)) ?? '';

const UUIDS = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A number under a name like these counts people or their records. */
const COUNT_KEY =
  /count|total|headcount|filled|approved|pending|open|waiting|overdue|members|people|joiners|unread/i;

function countAboveZero(value: unknown, key = ''): string | null {
  if (typeof value === 'number')
    return value > 0 && (key === '' || COUNT_KEY.test(key)) ? key : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = countAboveZero(item, key);
      if (found !== null) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const [name, inner] of Object.entries(value)) {
      const found = countAboveZero(inner, name);
      if (found !== null) return found || name;
    }
  }
  return null;
}

/** Writes lines where a session can read them without the log (a note on the run's page). */
function note(level: 'notice' | 'error', title: string, lines: readonly string[]): void {
  if (!process.env.GITHUB_ACTIONS || lines.length === 0) return;
  // One line: a note of several lines did not reach the run page.
  const body = lines
    .join(' | ')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 3500)
    .replace(/%/g, '%25');
  console.log(`::${level} title=${title}::${body}`);
}

/**
 * Kinds of record the test database holds, a real row of each of which is offered to both logins by
 * every procedure whose input takes an identifier. The test fails when one of these has no row: a
 * kind that silently dropped out would be asked about only with an identifier nobody has. One more is
 * added by the set-up without its table being named here: a confidential matter, raised through the
 * helpdesk package (only that package reads those tables).
 */
const RECORD_TABLES = [
  'people',
  'users',
  'employments',
  'positions',
  'job_openings',
  'requisitions',
  'joining_policies',
  'exit_cases',
  'assets',
  'approval_requests',
  'documents',
  'document_templates',
  'person_identifiers',
  'person_bank_accounts',
  'pay_assignments',
  'notifications',
];

/**
 * Kinds of record the test database holds no row of today (its seeds make none: no candidate, offer,
 * joining, asset hand-over, pay revision, payroll run, ordinary helpdesk case and so on). Procedures
 * that read these are asked only with an identifier nobody has, which proves nothing about what a
 * real row's reader would see; the hand-off note says so. A row is offered as soon as a seed makes
 * one, and the run's notes name the tables that had none.
 */
const TABLES_WITHOUT_ROWS = [
  'candidates',
  'applications',
  'interviews',
  'assessments',
  'background_checks',
  'candidate_references',
  'hiring_decisions',
  'resume_extractions',
  'candidate_duplicates',
  'talent_pool_views',
  'offers',
  'appointment_letters',
  'onboarding_cases',
  'onboarding_items',
  'joinings',
  'joining_tasks',
  'joining_letters',
  'joining_probation_reviews',
  'joining_acknowledgements',
  'exit_letters',
  'exit_case_changes',
  'exit_clearance_items',
  'asset_holdings',
  'asset_handovers',
  'asset_clearances',
  'asset_clearance_lines',
  'asset_reports',
  'asset_write_offs',
  'approval_delegations',
  'access_changes',
  'signing_requests',
  'document_render_requests',
  'movements',
  'movement_letters',
  'person_change_requests',
  'pay_revisions',
  'payroll_runs',
  'period_close_periods',
  'helpdesk_cases',
  'company_change_requests',
  'go_live_batches',
  'incentive_cycles',
  'incentive_statements',
];

/**
 * Invented values put into real rows by the set-up, and looked for in every answer: the checks on
 * identifiers, names and counts alone would let a salary, a PAN or the words of a complaint through.
 */
const PLANT = {
  person: 'Zephyrine Quillfeather',
  login: 'Ottoline Brackenridge',
  dateOfBirth: '1961-02-27',
  pan: 'ZQXPT9731K',
  bankAccount: '918273645501',
  annualPayPaise: '173946500',
  fileName: 'ombrelune-ledger-8841.pdf',
  documentTitle: 'Ombrelune ledger 8841',
  complaint:
    'Thistlewick stores ledger: the entries for March were altered after sign-off, and I was told to keep quiet about it.',
};

/**
 * Procedures known to answer differently for an identifier that exists and one that does not, to a
 * login that may see neither ("existence by answer", section 5.1 of the hand-off note): no field of
 * the record comes back. Listed so that the list cannot grow unnoticed; an entry leaves when its
 * procedure answers "not found" both ways.
 */
const EXISTENCE_BY_ANSWER = new Set([
  'assets.register.writeOffAsset',
  'assets.handover.returnItem',
  'assets.clearance.person',
  'assets.clearance.setDate',
  'assets.clearance.setLine',
  'assets.clearance.submit',
  'assets.clearance.cancel',
  'pipeline.candidates.get',
  'pipeline.candidates.timeline',
  'pipeline.candidates.mentionable',
  'pipeline.candidates.addNote',
  'pipeline.candidates.setTags',
  'pipeline.candidates.updateProfile',
  'pipeline.candidates.withdrawConsent',
  'pipeline.extraction.decide',
  'pipeline.messages.preview',
  'pipeline.messages.send',
  'interviews.decision.withdraw',
  'interviews.assessments.recordResult',
  'interviews.assessments.cancel',
  'interviews.assessments.fileUrl',
  'interviews.checks.references.outcome',
  'interviews.checks.references.remove',
  'interviews.checks.background.update',
  'interviews.checks.background.reportUrl',
  'joining.probation.letterLink',
  'offboarding.resume',
  'offboarding.restoreAccess',
  'offboarding.settlement.open',
  'offboarding.rehire',
  'offboarding.letters.signatories',
  'offboarding.letters.prepare',
  'offboarding.letters.link',
  'offboarding.mine.letter',
  'offboarding.change.request',
  'offboarding.change.caseOf',
  'offboarding.mine.answer',
  'offboarding.interview.record',
  'hiring.applications.enter',
  'hiring.requisitions.create',
  'access.account.recoveryLink',
  'access.changes.get',
  'company.changes.get',
]);

/**
 * Tables a login with no role may change by calling everything: its own notifications and
 * notification preferences, and the audit of these. Not a delegation: approvals are handed over
 * between colleagues only, so `approvals.delegations.create` refuses these two logins.
 */
const MAY_CHANGE = new Set([
  'audit_log',
  'notifications',
  'notification_deliveries',
  'notification_preferences',
]);

/*
 * The two guards that only read what the application loads, so they hold without a database too: a
 * `pnpm test` on a machine with no Postgres still fails on a new procedure nobody classed.
 */
describe('what the router leaves in place (no database)', () => {
  it('lists every procedure that asks for no permission, each with what guards it', () => {
    const open = procedures()
      .filter((procedure) => procedure.permissions === null)
      .map((procedure) => procedure.path)
      .sort();
    const listed = Object.keys(OPEN_PROCEDURES).sort();
    // In the router but not in the list: a new procedure without a permission. Give it one
    // (`permissionProcedure`), or add its line to open-procedures.ts saying what its service does.
    expect(
      open.filter((path) => !(path in OPEN_PROCEDURES)),
      'procedures that ask for no permission and are not in open-procedures.ts',
    ).toEqual([]);
    // In the list but no longer open: removed, renamed, or now behind a permission.
    expect(
      listed.filter((path) => !open.includes(path)),
      'lines of open-procedures.ts whose procedure is gone or now asks for a permission',
    ).toEqual([]);
  });

  it('has the colleague rule for handing approvals over registered once the router is loaded', () => {
    // Core applies no such rule until a module registers one (delegations.ts): the application must
    // never start without it. The router of this file is the one the web server serves.
    expect(Object.keys(appRouter._def.procedures).length).toBeGreaterThan(900);
    expect(hasDelegationPartyRule()).toBe(true);
  });
});

describe.skipIf(!gate.available)('every procedure, for a login with no role (database)', () => {
  let t: SeededTestDatabase;
  let noRole: { userId: string; actor: Actor; name: string; email: string };
  let outside: { userId: string; actor: Actor; name: string; email: string };
  let personId: string;
  let loginId: string;
  let search: string;
  let exitCaseId: string;
  /** One real row of each kind of record, and a second where there is one. */
  let records: { table: string; id: string; second?: string }[];
  /** Tables of `RECORD_TABLES` that are not there, or that the test database holds no row of. */
  let missing: string[];
  /** Tables of `TABLES_WITHOUT_ROWS` that did hold a row (it was offered), and those that held none. */
  let surprised: string[];
  let without: string[];
  /** What was planted, with what to look for in an answer; and what could not be planted. */
  let planted: { what: string; find: (string | RegExp)[] }[];
  let unplanted: string[];
  /** Every name, e-mail address and phone number of a person, a login or a candidate. */
  let said: string[];

  const query = <R extends Record<string, unknown>>(sql: string, values: unknown[] = []) =>
    t.client.pool.query<R>(sql, values).then((result) => result.rows);

  const contextFor = (userId: string): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async (): Promise<SessionUser> => ({
      userId,
      orgId: t.orgId,
      userType: 'staff',
      twoFactorEnabled: true,
    }),
    request: { requestId: 'test-request', ipAddress: '10.4.4.4' },
  });
  const as = (userId: string) => createCaller(contextFor(userId));

  async function fingerprints(): Promise<Map<string, string>> {
    const tables = await query<{ name: string }>(
      `select table_name as name from information_schema.tables
        where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
    );
    const out = new Map<string, string>();
    for (const { name } of tables) {
      const [row] = await query<{ h: string }>(
        `select md5(coalesce(string_agg(md5(x::text), '' order by md5(x::text)), '')) as h
           from "${name}" x`,
      );
      out.set(name, row!.h);
    }
    return out;
  }

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    const db = t.client.db;
    await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    await seedHomeForTest(t);

    // The two logins: one with no role at all, one holding the real external committee member role.
    const made = await provisionStaffUser(db, systemActor(t.orgId), {
      name: 'Yamini No-Roles',
      email: 'yamini.no-roles@demo.solarhr.test',
      password: 'a long enough test password',
    });
    const member = await addLogin(t, { name: 'Xavier Outside-Member', roleKey: 'external_member' });
    const login = async (userId: string) => {
      const [row] = await query<{ name: string; email: string }>(
        `select name, email from users where id = $1`,
        [userId],
      );
      return {
        userId,
        actor: await loadActor(db, { orgId: t.orgId, userId }),
        name: row!.name,
        email: row!.email,
      };
    };
    noRole = await login(made.id);
    outside = await login(member.userId);

    // A real exit case, so that offboarding is asked about a record that exists.
    const raised = await invoke(as(t.userId('hrexec')), 'offboarding.raise', {
      personId: t.id('person:POS-0007'),
      reason: 'end_of_contract',
      noticeStart: businessDate('Asia/Kolkata'),
      lastDay: '2030-01-15',
    });
    // If the demo company already has that exit under way, any case still awaiting approval will do.
    const [waiting] = raised.ok
      ? [(raised.value as { id: string }).id]
      : (
          await query<{ id: string }>(
            `select id from exit_cases where org_id = $1 and stage = 'pending' limit 1`,
            [t.orgId],
          )
        ).map((row) => row.id);
    expect(waiting, `an exit case to ask about (raising one: ${answer(raised)})`).toBeTruthy();
    exitCaseId = waiting!;

    const [person] = await query<{ id: string }>(
      `select p.id from people p
         join employments e on e.person_id = p.id and e.end_date is null
         join person_details d on d.person_id = p.id
        where p.org_id = $1 and p.active and p.id <> $2 order by p.full_name limit 1`,
      [t.orgId, t.id('person:POS-0007')],
    );
    personId = person!.id;
    loginId = t.userId('hradmin');

    // Planting writes past the guards that keep approved rows as they are: one statement, in its own
    // transaction, on the owner's connection.
    const forced = async (sql: string, values: unknown[]): Promise<boolean> => {
      const connection = await t.client.pool.connect();
      try {
        await connection.query('begin');
        await connection.query('set local session_replication_role = replica');
        const done = await connection.query(sql, values);
        await connection.query('commit');
        return (done.rowCount ?? 0) > 0;
      } catch (error) {
        await connection.query('rollback').catch(() => undefined);
        throw error;
      } finally {
        connection.release();
      }
    };
    planted = [];
    unplanted = [];
    const plant = async (
      what: string,
      find: (string | RegExp)[],
      work: () => Promise<boolean>,
    ): Promise<void> => {
      try {
        if (await work()) planted.push({ what, find });
        else unplanted.push(`${what}: no row to put it in`);
      } catch (error) {
        unplanted.push(`${what}: ${String(error).slice(0, 200)}`);
      }
    };
    const masked = (last4: string) => new RegExp(`[Xx*•]{2,}[ -]?${last4}`);
    const cipher = getFieldCipher();

    await plant('a person’s name', PLANT.person.split(' '), () =>
      forced(`update people set full_name = $2 where id = $1`, [personId, PLANT.person]),
    );
    await plant('a login’s name', PLANT.login.split(' '), () =>
      forced(`update users set name = $2 where id = $1`, [loginId, PLANT.login]),
    );
    // What a search is made with: the start of the planted first name.
    search = PLANT.person.slice(0, 4);
    await plant('a date of birth', [PLANT.dateOfBirth, '27-02-1961', '27/02/1961'], () =>
      forced(`update person_details set date_of_birth = $2 where person_id = $1`, [
        personId,
        PLANT.dateOfBirth,
      ]),
    );

    const withId = new Set(
      (
        await query<{ name: string }>(
          `select c.table_name as name from information_schema.columns c
             join information_schema.columns o
               on o.table_schema = c.table_schema and o.table_name = c.table_name
              and o.column_name = 'org_id'
            where c.table_schema = 'public' and c.column_name = 'id' and c.data_type = 'uuid'`,
        )
      ).map((row) => row.name),
    );
    // The rows the sealed values are planted in are the rows offered for their tables.
    const one = async (sql: string, values: unknown[]) =>
      (await query<{ id: string }>(sql, values))[0]?.id;
    const panRow = await one(
      `select id from person_identifiers where org_id = $1 and kind = 'pan'
        order by (person_id = $2) desc, id limit 1`,
      [t.orgId, personId],
    );
    const bankRow = await one(
      `select id from person_bank_accounts where org_id = $1
        order by (person_id = $2) desc, id limit 1`,
      [t.orgId, personId],
    );
    const payRow = await one(
      `select id from pay_assignments where org_id = $1 order by id limit 1`,
      [t.orgId],
    );
    const fileRow = await one(
      `select id from document_versions where org_id = $1 order by id limit 1`,
      [t.orgId],
    );
    const chosen: Record<string, string | undefined> = {
      people: personId,
      users: loginId,
      exit_cases: exitCaseId,
      person_identifiers: panRow,
      person_bank_accounts: bankRow,
      pay_assignments: payRow,
    };

    records = [];
    missing = [];
    surprised = [];
    without = [];
    for (const table of [...RECORD_TABLES, ...TABLES_WITHOUT_ROWS]) {
      const expected = RECORD_TABLES.includes(table);
      if (!withId.has(table)) {
        missing.push(`${table} (no such table with an id and an organisation)`);
        continue;
      }
      const rows = (
        await query<{ id: string }>(
          `select id from "${table}" where org_id = $1 order by id limit 3`,
          [t.orgId],
        )
      ).map((row) => row.id);
      const id = chosen[table] ?? rows[0];
      if (!id) {
        (expected ? missing : without).push(table);
        continue;
      }
      if (!expected) surprised.push(table);
      const second = rows.find((other) => other !== id);
      records.push({ table, id, ...(second ? { second } : {}) });
    }

    await plant('a PAN', [PLANT.pan, masked(PLANT.pan.slice(-4))], async () => {
      if (!panRow) return false;
      const sealed = await sealSensitive(cipher, {
        orgId: t.orgId,
        kind: 'pan',
        purpose: 'person_identifiers.value',
        value: PLANT.pan,
      });
      return forced(
        `update person_identifiers set value_enc = $2, value_bidx = $3, value_last4 = $4
          where id = $1`,
        [panRow, sealed.enc, sealed.bidx, sealed.last4],
      );
    });
    await plant(
      'a bank account number',
      [PLANT.bankAccount, masked(PLANT.bankAccount.slice(-4))],
      async () => {
        if (!bankRow) return false;
        const sealed = await sealSensitive(cipher, {
          orgId: t.orgId,
          kind: 'bank_account',
          purpose: 'person_bank_accounts.account',
          value: PLANT.bankAccount,
        });
        return forced(
          `update person_bank_accounts set account_enc = $2, account_bidx = $3, account_last4 = $4
            where id = $1`,
          [bankRow, sealed.enc, sealed.bidx, sealed.last4],
        );
      },
    );
    // Yearly pay, in paise as it is sealed, and in rupees as a screen would show it.
    await plant('a salary', [PLANT.annualPayPaise, PLANT.annualPayPaise.slice(0, -2)], async () => {
      if (!payRow) return false;
      const sealed = await sealSensitive(cipher, {
        orgId: t.orgId,
        kind: 'salary',
        purpose: 'pay_assignments.annual_pay',
        value: PLANT.annualPayPaise,
      });
      return forced(`update pay_assignments set annual_pay_enc = $2 where id = $1`, [
        payRow,
        sealed.enc,
      ]);
    });
    await plant('a document’s file name', [PLANT.fileName, PLANT.documentTitle], async () => {
      if (!fileRow) return false;
      await forced(
        `update documents set title = $2
          where id = (select document_id from document_versions where id = $1)`,
        [fileRow, PLANT.documentTitle],
      );
      return forced(`update document_versions set file_name = $2 where id = $1`, [
        fileRow,
        PLANT.fileName,
      ]);
    });
    // A confidential matter raised by a colleague, read by a committee neither login sits on. Its id
    // is offered like any other record's; its words are looked for in every answer.
    await plant('the words of a complaint', ['Thistlewick', 'altered after sign-off'], async () => {
      await seatMember(t, {
        kind: 'grievance',
        userId: t.userId('director'),
        role: 'presiding',
        proposedBy: t.userId('admin'),
        decidedBy: t.userId('hradmin'),
      });
      const raiser = await loadActor(db, { orgId: t.orgId, userId: t.userId('manager') });
      const matter = await withScope(db, raiser, (s) =>
        raiseMatter(s, {
          kind: 'grievance',
          words: PLANT.complaint,
          respondents: [],
          named: [],
          aboutManager: false,
        }),
      );
      records.push({ table: 'a confidential matter', id: matter.id });
      return true;
    });

    const columns = await query<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
        where table_schema = 'public'
          and table_name in ('people', 'users', 'candidates', 'applications')
          and data_type in ('text', 'character varying')
          and column_name ~ '(^|_)(name|email|phone|mobile)(_|$)'`,
    );
    const values = new Set<string>();
    for (const { table_name, column_name } of columns) {
      const rows = await query<{ v: string }>(
        `select distinct "${column_name}" as v from "${table_name}"
          where org_id = $1 and "${column_name}" is not null`,
        [t.orgId],
      );
      for (const { v } of rows) {
        const digits = v.replace(/\D/g, '').length;
        if (v.length >= 6 && (v.includes(' ') || v.includes('@') || digits >= 10)) values.add(v);
      }
    }
    said = [...values];
  }, 600_000);
  afterAll(() => t?.drop());

  it('has real records to ask about, so the checks below can fail', () => {
    // A kind of record with no row would be asked about only with an identifier nobody has, and
    // nobody would know: every table in the list must be there and hold a row.
    expect(missing, 'tables of RECORD_TABLES with no row in the test database').toEqual([]);
    // Everything that is looked for was really put there: a search for a value nobody planted finds
    // nothing whatever comes back.
    expect(unplanted, 'values that could not be planted').toEqual([]);
    expect(planted.map((plant) => plant.what)).toEqual([
      'a person’s name',
      'a login’s name',
      'a date of birth',
      'a PAN',
      'a bank account number',
      'a salary',
      'a document’s file name',
      'the words of a complaint',
    ]);
    expect(records.map((record) => record.table)).toContain('a confidential matter');
    expect(records.map((record) => record.table)).toEqual(
      expect.arrayContaining(['people', 'users', 'employments', 'positions', 'exit_cases']),
    );
    expect(said.length).toBeGreaterThan(20);
    expect(hasPermission(outside.actor, 'confidential.case.read')).toBe(true);
    expect(outside.actor.grants.map((grant) => grant.permission)).toEqual([
      'confidential.case.read',
    ]);
    expect(noRole.actor.grants).toEqual([]);
  });

  it('gives a login with no role, and an external committee member, nothing of anyone else', async () => {
    const before = await fingerprints();
    const findings: string[] = [];
    const answered = new Map<string, Set<string>>();
    const byExistence = new Set<string>();
    let calls = 0;

    /** Procedures no input could be built for, said once whichever login found it. */
    const unbuildable = new Set<string>();
    /** Real-row calls that ended in "bad input", which says nothing about what the row's reader may see. */
    const badInput = new Map<string, number>();
    let realCalls = 0;

    /** A real person and login where the key names one; the record's id in every other identifier. */
    const real = (other: string): Fill => ({
      id: (key) => (PERSON_KEY.test(key) ? personId : LOGIN_KEY.test(key) ? loginId : other),
      search,
    });
    /**
     * The same, for an input that takes two records and refuses the same one twice: the first
     * identifier field gets the record, the others a second row of its kind.
     */
    const realPair = (first: string, second: string): Fill => {
      const given = new Map<string, string>();
      return {
        id: (key) => {
          if (PERSON_KEY.test(key)) return personId;
          if (LOGIN_KEY.test(key)) return loginId;
          if (!given.has(key)) given.set(key, given.size === 0 ? first : second);
          return given.get(key)!;
        },
        search,
      };
    };

    const sweep = async (who: typeof noRole, label: string, mutations: boolean) => {
      const caller = as(who.userId);
      const own = new Set(
        [
          ID,
          t.orgId,
          who.userId,
          ...(
            await query<{ id: string; role_id: string }>(
              `select id, role_id from role_assignments where user_id = $1`,
              [who.userId],
            )
          ).flatMap((row) => [row.id, row.role_id]),
        ].map((id) => id.toLowerCase()),
      );

      const judge = (
        procedure: Procedure,
        past: boolean,
        outcome: Outcome,
        asked: string,
        input: unknown,
      ) => {
        const where = `${label}: ${procedure.path}${asked}`;
        // Looked for in every answer, a refusal's message included: a name or a contact of anyone
        // else, and each planted value (a salary, a PAN, a bank account, a date of birth, a file
        // name, the words of a complaint, a single word of a name).
        const spoken = outcome.ok ? asText(outcome.value) : outcome.message;
        const names = said.filter((s) => s !== who.name && s !== who.email && spoken.includes(s));
        if (names.length > 0)
          findings.push(`${where} returned names or contacts: ${names.slice(0, 3).join(', ')}`);
        const found = planted.filter((plant) =>
          plant.find.some((value) =>
            typeof value === 'string' ? spoken.includes(value) : value.test(spoken),
          ),
        );
        if (found.length > 0)
          findings.push(`${where} returned ${found.map((plant) => plant.what).join(', ')}`);
        if (!outcome.ok) {
          if (outcome.code === 'INTERNAL_SERVER_ERROR' || outcome.code === 'THROWN')
            findings.push(`${where} failed instead of refusing: ${outcome.message.slice(0, 120)}`);
          // The door says "forbidden"; the demo's door says "not found" while demo mode is off.
          else if (
            (!past || procedure.kind === 'candidate') &&
            outcome.code !== 'FORBIDDEN' &&
            outcome.code !== 'NOT_FOUND'
          )
            findings.push(`${where} answered ${outcome.code} at a door that should refuse`);
          return;
        }
        if (!past || procedure.kind === 'candidate') {
          findings.push(`${where} answered a login that holds none of its permissions`);
          return;
        }
        answered.set(label, (answered.get(label) ?? new Set<string>()).add(procedure.path));
        if (procedure.mutation && procedure.kind !== 'own')
          findings.push(`${where} changed something (only "own" procedures may succeed)`);
        const body = asText(outcome.value);
        // An identifier the call itself sent says nothing by coming back (a list of what was refused).
        const sent = new Set((asText(input).match(UUIDS) ?? []).map((id) => id.toLowerCase()));
        const ids = [...new Set(body.match(UUIDS) ?? [])].filter(
          (id) => !own.has(id.toLowerCase()) && !sent.has(id.toLowerCase()),
        );
        if (ids.length > 0)
          findings.push(`${where} returned ${ids.length} identifier(s) of records, e.g. ${ids[0]}`);
        const counted = countAboveZero(outcome.value);
        if (counted !== null) findings.push(`${where} returned a count above zero (${counted})`);
      };

      for (const procedure of procedures()) {
        if (procedure.kind === 'public' || procedure.mutation !== mutations) continue;
        const past =
          procedure.permissions === null ||
          procedure.permissions.some((permission) => hasPermission(who.actor, permission));
        // What the input holds: any identifier, and any that is not a person's or a login's.
        const marked = asText(
          inputFor(procedure, {
            id: (key) => (PERSON_KEY.test(key) || LOGIN_KEY.test(key) ? ID : OTHER_ID),
            search,
          }).input,
        );
        const holds = {
          id: marked.includes(ID) || marked.includes(OTHER_ID),
          other: marked.includes(OTHER_ID),
        };
        const base = inputFor(procedure, { id: () => ID, search });
        // A guarded door refuses before it reads the input, so only an open one needs a valid input.
        if (!base.valid && past) {
          if (!unbuildable.has(procedure.path))
            findings.push(`${procedure.path}: no input its own schema accepts could be built`);
          unbuildable.add(procedure.path);
          continue;
        }
        const first = await invoke(caller, procedure.path, base.input);
        calls += 1;
        judge(procedure, past, first, '', base.input);
        // A door that refuses before reading the input refuses whatever the input is.
        if (!past || !holds.id || procedure.kind === 'candidate') continue;
        // Both logins are offered every kind of record wherever the input takes one; an input that
        // takes only a person or a login needs one call.
        const offered = holds.other ? records : records.slice(0, 1);
        for (const record of offered) {
          const asked = ` (a real row of ${record.table})`;
          const { input } = inputFor(procedure, real(record.id));
          let outcome = await invoke(caller, procedure.path, input);
          calls += 1;
          realCalls += 1;
          judge(procedure, past, outcome, asked, input);
          if (answer(outcome) !== answer(first)) byExistence.add(procedure.path);
          // "Bad input" proves nothing about the row. Where the input takes two records, the same
          // one twice may be what was refused: ask again with a second row of the kind.
          if (!outcome.ok && outcome.code === 'BAD_REQUEST' && record.second) {
            const pair = inputFor(procedure, realPair(record.id, record.second));
            if (asText(pair.input) !== asText(input)) {
              outcome = await invoke(caller, procedure.path, pair.input);
              calls += 1;
              judge(procedure, past, outcome, `${asked}, two rows`, pair.input);
              if (answer(outcome) !== answer(first)) byExistence.add(procedure.path);
            }
          }
          if (!outcome.ok && outcome.code === 'BAD_REQUEST')
            badInput.set(procedure.path, (badInput.get(procedure.path) ?? 0) + 1);
        }
      }
    };

    // Reads first, for both logins, so that what a mutation of their own leaves behind (a notification
    // preference) is not what a later read is judged on.
    await sweep(noRole, 'no role', false);
    await sweep(outside, 'external member', false);
    await sweep(noRole, 'no role', true);
    await sweep(outside, 'external member', true);

    for (const path of [...byExistence].sort())
      if (!EXISTENCE_BY_ANSWER.has(path))
        findings.push(`${path} answers differently for a record that exists and one that does not`);

    // Nothing in the database changed, but what is these two logins' own.
    const after = await fingerprints();
    const changed = [...after.keys()].filter((table) => after.get(table) !== before.get(table));
    for (const table of changed)
      if (!MAY_CHANGE.has(table)) findings.push(`table ${table} changed`);
    const handed = await query<{ n: number }>(
      `select count(*)::int as n from approval_delegations
        where delegator_id = any($1::uuid[]) or delegate_id = any($1::uuid[])`,
      [[noRole.userId, outside.userId]],
    );
    if (handed[0]!.n > 0) findings.push('a delegation names a login that is not a colleague');

    note('notice', 'Role-less sweep: reach', [
      `${procedures().length} procedures; ${calls} calls; ${realCalls} with a real row`,
      `rows of: ${records.map((r) => r.table).join(' ')}`,
      `no row of: ${without.join(' ') || 'none'}`,
      `a row after all of: ${surprised.join(' ') || 'none'}`,
      `planted: ${planted.map((plant) => plant.what).join('; ')}`,
      `tables changed: ${changed.join(' ') || 'none'}`,
    ]);
    // Real-row calls answered "bad input": they say nothing about the row. Named for the hand-off note.
    const bad = [...badInput.entries()].sort(([a], [b]) => a.localeCompare(b));
    const badCalls = bad.reduce((sum, [, count]) => sum + count, 0);
    for (let from = 0; from < Math.max(bad.length, 1); from += 60)
      note('notice', `Role-less sweep: bad input ${from / 60 + 1}`, [
        `${bad.length} procedures and ${badCalls} of ${realCalls} real-row calls ended in bad input`,
        bad
          .slice(from, from + 60)
          .map(([path, count]) => `${path} ${count}`)
          .join(' '),
      ]);
    note('notice', 'Role-less sweep: existence by answer seen', [
      `${byExistence.size}: ${[...byExistence].sort().join(' ')}`,
    ]);
    for (const [label, paths] of answered)
      note('notice', `Role-less sweep: answered ${label}`, [
        `${paths.size}: ${[...paths].join(' ')}`,
      ]);
    note('error', 'Role-less sweep findings', findings);
    if (findings.length > 0)
      expect.fail(
        `${findings.length} finding(s):\n${findings
          .slice(0, 36)
          .map((line) => line.slice(0, 280))
          .join('\n')}`,
      );
  }, 1_200_000);

  it('answers the same whether a person has an employment and whatever stage an exit case is in', async () => {
    const [unemployed] = await query<{ id: string }>(
      `select p.id from people p where p.org_id = $1
          and not exists (select 1 from employments e where e.person_id = p.id) limit 1`,
      [t.orgId],
    );
    const peopleToAsk = [personId, ...(unemployed ? [unemployed.id] : [])];
    const shapes: [string, (id: string) => unknown, string[]][] = [
      ['people.job.update', (id) => ({ personId: id, values: {} }), peopleToAsk],
      ['people.job.issueCode', (id) => ({ personId: id }), peopleToAsk],
      ['offboarding.decide', (id) => ({ caseId: id, action: 'reject' }), [exitCaseId]],
      [
        'offboarding.decide',
        (id) => ({ caseId: id, action: 'approve', lastDay: '2030-01-15' }),
        [exitCaseId],
      ],
      ['offboarding.withdraw', (id) => ({ caseId: id }), [exitCaseId]],
      ['offboarding.mine.withdraw', (id) => ({ caseId: id }), [exitCaseId]],
    ];
    const ask = async (stage: string) => {
      for (const who of [noRole, outside]) {
        const caller = as(who.userId);
        for (const [path, input, ids] of shapes) {
          const nobodys = await invoke(caller, path, input(ID));
          expect(answer(nobodys), `${path}, an id nobody has`).toMatch(/^NOT_FOUND /);
          for (const id of ids)
            expect(answer(await invoke(caller, path, input(id))), `${path}, ${stage}`).toBe(
              answer(nobodys),
            );
        }
      }
    };
    await ask('awaiting approval');
    // The same case once it is no longer awaiting approval, and set aside.
    await t.client.pool.query(
      `update exit_cases set stage = 'set_aside', set_aside_on = current_date where id = $1`,
      [exitCaseId],
    );
    await ask('set aside');
  });

  it('leaves HR and an employee what they had', async () => {
    // HR still gets past the check to the job facts of a real person: any answer but a refusal.
    const hr = await invoke(as(t.userId('hradmin')), 'people.job.update', {
      personId,
      values: {},
    });
    expect(['FORBIDDEN', 'NOT_FOUND', 'UNAUTHORIZED'], answer(hr)).not.toContain(
      hr.ok ? 'OK' : hr.code,
    );
    // An employee still may not change job facts, their own included.
    const [mine] = await query<{ id: string }>(`select id from people where user_id = $1`, [
      t.userId('employee'),
    ]);
    const employee = as(t.userId('employee'));
    for (const id of [personId, ...(mine ? [mine.id] : [])]) {
      const outcome = await invoke(employee, 'people.job.update', { personId: id, values: {} });
      expect(['FORBIDDEN', 'NOT_FOUND'], answer(outcome)).toContain(
        outcome.ok ? 'OK' : outcome.code,
      );
    }
  });
});
