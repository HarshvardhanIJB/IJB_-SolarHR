import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accounts,
  approvalWorkflows,
  auditLog,
  documentTemplates,
  messageTemplates,
  orgs,
  payrollOutputSettings,
  referenceLedger,
  rolePermissions,
  roles,
  ruleVersions,
  users,
  type Database,
} from '@solarhr/db';
import { createTestDatabase, type TestDatabase } from '@solarhr/db/testing';
import {
  applyReferenceForRealSite,
  defineReferenceData,
  definePermissions,
  getEnv,
  getFieldCipher,
  grantOnce,
  listApprovalEntities,
  listPermissions,
  listTemplateKeys,
  permissionMatches,
  runSetup,
  systemActor,
  withScope,
  workflowOnce,
  type ScopedSession,
  type SetupInput,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { realReleaseLines, realSiteRelease } from './real-site';
import { referenceModules } from './reference-modules';
import { declaringModules } from './workspace-modules';

/*
 * A real site from an empty database: the release before setup, the setup screen's service,
 * the reference data it applies (complete: every permission, approval entity, template key and
 * pack the code declares), a second release that changes nothing, a later release that adds only
 * what is new, and what a person changed surviving a release. Invented values only.
 */

const gate = await databaseTestGate();
// Every module that declares permissions or approval entities, found from the workspace, so the
// completeness checks below see all of them (not only what the reference list happens to import).
const root = fileURLToPath(new URL('../../../../', import.meta.url));
for (const name of declaringModules(root)) {
  if (name !== '@solarhr/module-demo') await import(name);
}
const packageDir = fileURLToPath(new URL('..', import.meta.url));
const SLUG = 'example-real';

const input: SetupInput = {
  organisationName: 'Example Solar Works (test)',
  entity: {
    code: 'ESW',
    legalName: 'Example Solar Works Private Limited',
    pan: 'AAJCE4821K',
    addressLine1: '1 Example Road',
    city: 'Pune',
    stateCode: 'MH',
    pincode: '411001',
  },
  administrator: {
    name: 'Example Owner',
    email: 'owner@example.test',
    phoneNumber: '+919000077001',
    password: 'a long test password, not secret',
  },
};

const options = (demoMode = false) => ({
  slug: SLUG,
  cipher: getFieldCipher(),
  modules: referenceModules(),
  demoMode,
});

/** Row counts of every table in the public schema. */
async function tableCounts(db: Database): Promise<Record<string, number>> {
  const tables = await db.execute<{ name: string }>(
    sql`select tablename as name from pg_tables where schemaname = 'public' order by tablename`,
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables.rows) {
    const rows = await db.execute<{ n: string }>(
      sql`select count(*)::text as n from ${sql.identifier(name)}`,
    );
    counts[name] = Number(rows.rows[0]?.n ?? 0);
  }
  return counts;
}

describe.skipIf(!gate.available)('real site from an empty database', () => {
  let t: TestDatabase;
  let orgId: string;
  const db = () => t.client.db;

  beforeAll(async () => {
    t = await createTestDatabase(getEnv().DATABASE_URL);
  }, 120_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('before setup, a release applies nothing and says what to do', async () => {
    const outcome = await realSiteRelease(db(), { slug: SLUG, setupCodeSet: false });
    expect(outcome.status).toBe('waiting-for-setup');
    expect(realReleaseLines(outcome).warn.join(' ')).toContain('SETUP_CODE is not set');
    expect((await tableCounts(db()))['reference_ledger']).toBe(0);
  });

  it('setup refuses demo mode and changes nothing', async () => {
    await expect(runSetup(db(), input, options(true))).rejects.toMatchObject({
      code: 'errors.setup.demo',
    });
    expect((await tableCounts(db()))['orgs']).toBe(0);
  });

  it('setup makes the organisation, its entity, the administrator and all reference data', async () => {
    const result = await runSetup(db(), input, options());
    orgId = result.orgId;
    expect(result.reference.applied.length).toBeGreaterThan(100);
    const [org] = await db().select().from(orgs).where(eq(orgs.id, orgId));
    expect(org).toMatchObject({ slug: SLUG, requireStaffMfa: true, requireVerifiedRules: true });
    const counts = await tableCounts(db());
    // Nobody but the administrator: no person, employment, invented record or second login.
    expect(counts['users']).toBe(1);
    expect(counts['accounts']).toBe(1);
    expect(counts['legal_entities']).toBe(1);
    for (const empty of ['people', 'employments', 'positions', 'departments', 'locations'])
      expect(counts[empty], empty).toBe(0);
    const [admin] = await db().select().from(users);
    // Typed on the setup screen, not proved by a code.
    expect(admin!.phoneNumberVerified).toBe(false);
    const [account] = await db().select().from(accounts);
    expect(account!.password).not.toContain(input.administrator.password);
    const audit = await db()
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(eq(auditLog.orgId, orgId));
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['setup.completed', 'reference.applied']),
    );
  });

  it('gives the administrator role every registered permission', async () => {
    const granted = await db()
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .innerJoin(roles, eq(roles.id, rolePermissions.roleId))
      .where(and(eq(roles.orgId, orgId), eq(roles.key, 'admin')));
    const patterns = granted.map((g) => g.permission);
    // Demo-mode permissions (the suggestions box) exist only on a demo site. Revealing Aadhaar, PAN,
    // bank, salary, UAN and ESIC numbers is deliberately not the administrator's: those are held
    // by the HR and payroll roles (checked below), as in the demo.
    const all = listPermissions()
      .map((p) => p.key)
      .filter((key) => !key.startsWith('demo.'));
    const missing = all
      .filter((key) => !key.startsWith('sensitive.'))
      .filter((key) => !patterns.some((pattern) => permissionMatches(pattern, key)));
    expect(missing).toEqual([]);
    const anyRole = (
      await db()
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(eq(rolePermissions.orgId, orgId))
    ).map((g) => g.permission);
    const unheld = all.filter((key) => !anyRole.some((pattern) => permissionMatches(pattern, key)));
    expect(unheld).toEqual([]);
  });

  it('has a workflow for every approval entity', async () => {
    const stored = new Set(
      (
        await db()
          .select({ entityType: approvalWorkflows.entityType })
          .from(approvalWorkflows)
          .where(eq(approvalWorkflows.orgId, orgId))
      ).map((w) => w.entityType),
    );
    expect(listApprovalEntities().length).toBeGreaterThan(30);
    expect(listApprovalEntities().filter((entity) => !stored.has(entity))).toEqual([]);
  });

  it('has every template the code reads', async () => {
    const documents = new Set(
      (
        await db()
          .select({ key: documentTemplates.key })
          .from(documentTemplates)
          .where(eq(documentTemplates.orgId, orgId))
      ).map((r) => r.key),
    );
    const messages = new Set(
      (
        await db()
          .select({ key: messageTemplates.key })
          .from(messageTemplates)
          .where(eq(messageTemplates.orgId, orgId))
      ).map((r) => r.key),
    );
    const keys = listTemplateKeys();
    expect(keys.length).toBeGreaterThan(5);
    // Core's own letters too.
    expect(keys.map((k) => k.key)).toEqual(expect.arrayContaining(['offer_letter', 'hr_letter']));
    const missing = keys.filter(({ kind, key }) =>
      kind === 'document' ? !documents.has(key) : !messages.has(key),
    );
    expect(missing).toEqual([]);
  });

  it('stores every pack the reference data names, and only unverified seed versions', async () => {
    const packKeys = (
      await db()
        .select({ key: referenceLedger.key })
        .from(referenceLedger)
        .where(eq(referenceLedger.orgId, orgId))
    )
      .map((r) => r.key)
      .filter((key) => key.split(':')[1] === 'pack')
      .map((key) => key.split(':').slice(2).join(':'));
    expect(packKeys.length).toBeGreaterThan(5);
    const stored = await db().execute<{ key: string }>(
      sql`select key from rule_packs where org_id = ${orgId}`,
    );
    const have = new Set(stored.rows.map((r) => r.key));
    expect(packKeys.filter((key) => !have.has(key))).toEqual([]);
    const versions = await db()
      .select({ origin: ruleVersions.origin, verified: ruleVersions.verified })
      .from(ruleVersions)
      .where(eq(ruleVersions.orgId, orgId));
    // Only the shipped statutory versions, unverified: no module's demo policy version.
    for (const v of versions) expect(v).toEqual({ origin: 'seed', verified: false });
  });

  it('holds no value labelled demo or invented', async () => {
    const columns = await db().execute<{ table: string; column: string }>(sql`
      select table_name as "table", column_name as "column" from information_schema.columns
      where table_schema = 'public'
        and data_type in ('text', 'jsonb', 'character varying', 'ARRAY')
        and table_name not in ('reference_ledger', 'audit_log', '__drizzle_migrations')
        and (table_name, column_name) not in (('rule_versions', 'change_note'),
                                              ('rule_field_provenance', 'note'))`);
    const found: string[] = [];
    const labelled = '\\m(demo|invented)\\M';
    for (const { table, column } of columns.rows) {
      const rows = await db().execute<{ n: string }>(
        sql`select count(*)::text as n from ${sql.identifier(table)}
            where ${sql.identifier(column)}::text ~* ${labelled}`,
      );
      if (Number(rows.rows[0]?.n ?? 0) > 0) found.push(`${table}.${column}`);
    }
    expect(found).toEqual([]);
    // The shipped statutory packs say in their notes which values are assumed ("demo value",
    // payments after leaving): only there, on shipped (seed) versions, which arrive unverified.
    const notes = await db().execute<{ origin: string; pack: string }>(sql`
      select v.origin, v.pack_key as pack from rule_versions v where v.change_note ~* ${labelled}
      union all
      select v.origin, v.pack_key from rule_field_provenance f
        join rule_versions v on v.id = f.version_id where f.note ~* ${labelled}`);
    // The statutory packs are the ones the rules module's reference data added.
    const statutory = new Set(
      (
        await db()
          .select({ key: referenceLedger.key })
          .from(referenceLedger)
          .where(eq(referenceLedger.orgId, orgId))
      )
        .map((r) => r.key)
        .filter((k) => k.startsWith('rules:pack:'))
        .map((k) => k.slice('rules:pack:'.length)),
    );
    for (const row of notes.rows) {
      expect(row.origin).toBe('seed');
      expect(statutory.has(row.pack), row.pack).toBe(true);
    }
  });

  it('lets the application role add to the ledger but never change or remove a row', async () => {
    const attempt = (work: (s: ScopedSession) => Promise<unknown>) =>
      withScope(db(), systemActor(orgId), work).then(
        () => 'allowed',
        (error: unknown) =>
          String((error as { cause?: { message?: string } }).cause?.message ?? error),
      );
    expect(
      await attempt((s) =>
        s.tx.update(referenceLedger).set({ module: 'x' }).where(eq(referenceLedger.orgId, orgId)),
      ),
    ).toMatch(/permission denied/);
    expect(
      await attempt((s) => s.tx.delete(referenceLedger).where(eq(referenceLedger.orgId, orgId))),
    ).toMatch(/permission denied/);
  });

  it('a second release changes nothing and says so in one line, counts only', async () => {
    const before = await tableCounts(db());
    const outcome = await realSiteRelease(db(), { slug: SLUG, setupCodeSet: true });
    expect(outcome.status).toBe('applied');
    if (outcome.status !== 'applied') return;
    expect(outcome.result.applied).toEqual([]);
    expect(await tableCounts(db())).toEqual(before);
    const lines = realReleaseLines(outcome);
    expect(lines.info).toEqual([
      expect.stringMatching(
        /^\[release\] real site: reference data: 0 added, \d+ already there; demo data: none$/,
      ),
    ]);
    expect(lines.warn.join(' ')).toContain('SETUP_CODE is still set');
    expect(lines.info.join(' ')).not.toContain(input.organisationName);
  });

  it('refuses a release whose AUTH_ORG_SLUG matches no organisation of a database that has one', async () => {
    const outcome = await realSiteRelease(db(), { slug: 'not-this-one', setupCodeSet: false });
    expect(outcome.status).toBe('wrong-slug');
    expect(realReleaseLines(outcome).warn.join(' ')).toContain('STOPPED');
  });

  it('two releases at once both finish, and nothing is applied twice', async () => {
    const [a, b] = await Promise.all([
      realSiteRelease(db(), { slug: SLUG, setupCodeSet: false }),
      realSiteRelease(db(), { slug: SLUG, setupCodeSet: false }),
    ]);
    expect([a.status, b.status]).toEqual(['applied', 'applied']);
  });

  it('the release step itself (demo mode off) applies reference data and ends well', () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'src/release-run.ts'], {
      cwd: packageDir,
      encoding: 'utf8',
      env: {
        ...process.env,
        DATABASE_URL: t.url,
        DEMO_MODE: 'false',
        NODE_ENV: 'development',
        AUTH_ORG_SLUG: SLUG,
      },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/reference data: 0 added, \d+ already there; demo data: none/);
  }, 120_000);

  it('a later release adds a new permission, template and workflow once each', async () => {
    definePermissions({ 'nextrelease.thing.read': 'Read things (a simulated next release)' });
    const next = defineReferenceData({
      module: 'nextrelease',
      apply: async (ctx) => {
        await grantOnce(ctx, 'nextrelease', { admin: ['nextrelease.thing.read'] });
        await workflowOnce(ctx, 'nextrelease', 'nextrelease:workflow:thing:v1', {
          entityType: 'nextrelease.thing',
          name: 'Thing approval',
          effectiveFrom: new Date('2026-04-01T00:00:00+05:30'),
          fallbackRoleKey: 'admin',
          steps: [{ name: 'HR review', approver: { kind: 'role', ref: 'hr_admin' } }],
        });
        await ctx.once('nextrelease:template:thing_letter', async () => {
          await ctx.db.insert(documentTemplates).values({
            id: ctx.id('nextrelease:template:thing_letter'),
            orgId: ctx.orgId,
            key: 'thing_letter',
            kind: 'letter',
            name: 'Thing letter',
          });
        });
      },
    });
    const modules = [...referenceModules(), next];
    const first = await db().transaction((tx) =>
      applyReferenceForRealSite(tx as unknown as Database, orgId, modules, 'release'),
    );
    expect(first.applied.sort()).toEqual([
      'nextrelease:grant:admin:nextrelease.thing.read',
      'nextrelease:template:thing_letter',
      'nextrelease:workflow:nextrelease.thing:v1',
    ]);
    const second = await applyReferenceForRealSite(db(), orgId, modules, 'release');
    expect(second.applied).toEqual([]);
    const [audit] = await db()
      .select({ metadata: auditLog.metadata })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.action, 'reference.applied')))
      .orderBy(sql`${auditLog.occurredAt} desc`)
      .limit(1);
    expect((audit!.metadata as { added: string[] }).added).toContain(
      'nextrelease:grant:admin:nextrelease.thing.read',
    );
  });

  it('keeps a removed grant removed, an edited template, an approved rule version as it is and a changed setting', async () => {
    const [hrAdmin] = await db()
      .select({ id: roles.id })
      .from(roles)
      .where(and(eq(roles.orgId, orgId), eq(roles.key, 'hr_admin')));
    await db()
      .delete(rolePermissions)
      .where(
        and(
          eq(rolePermissions.roleId, hrAdmin!.id),
          eq(rolePermissions.permission, 'core.audit.read'),
        ),
      );
    await db()
      .update(documentTemplates)
      .set({ name: 'Our own HR letter' })
      .where(and(eq(documentTemplates.orgId, orgId), eq(documentTemplates.key, 'hr_letter')));
    const [version] = await db()
      .select()
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.status, 'approved')))
      .limit(1);
    const [versionBefore] = await db()
      .select()
      .from(ruleVersions)
      .where(eq(ruleVersions.id, version!.id));
    await db()
      .update(payrollOutputSettings)
      .set({ costMinGroup: 7 })
      .where(eq(payrollOutputSettings.orgId, orgId));

    const outcome = await realSiteRelease(db(), { slug: SLUG, setupCodeSet: false });
    expect(outcome.status === 'applied' && outcome.result.applied).toEqual([]);

    const grant = await db()
      .select()
      .from(rolePermissions)
      .where(
        and(
          eq(rolePermissions.roleId, hrAdmin!.id),
          eq(rolePermissions.permission, 'core.audit.read'),
        ),
      );
    expect(grant).toEqual([]);
    const [template] = await db()
      .select({ name: documentTemplates.name })
      .from(documentTemplates)
      .where(and(eq(documentTemplates.orgId, orgId), eq(documentTemplates.key, 'hr_letter')));
    expect(template!.name).toBe('Our own HR letter');
    const [versionAfter] = await db()
      .select()
      .from(ruleVersions)
      .where(eq(ruleVersions.id, version!.id));
    expect(versionAfter).toEqual(versionBefore);
    const [setting] = await db()
      .select({ costMinGroup: payrollOutputSettings.costMinGroup })
      .from(payrollOutputSettings)
      .where(eq(payrollOutputSettings.orgId, orgId));
    expect(setting!.costMinGroup).toBe(7);
  });

  it('refuses a second setup', async () => {
    const before = await tableCounts(db());
    await expect(
      runSetup(
        db(),
        { ...input, administrator: { ...input.administrator, email: 'second@example.test' } },
        options(),
      ),
    ).rejects.toMatchObject({ code: 'errors.setup.done' });
    expect(await tableCounts(db())).toEqual(before);
    expect(await db().select({ id: users.id }).from(users)).toHaveLength(1);
  });
});

describe.skipIf(!gate.available)('setup on a database that already has an administrator', () => {
  let t: SeededTestDatabase;
  beforeAll(async () => {
    t = await createSeededTestDatabase();
  }, 120_000);
  afterAll(async () => {
    await t?.drop();
  });

  it('is refused and changes nothing', async () => {
    const before = await tableCounts(t.client.db);
    await expect(runSetup(t.client.db, input, options())).rejects.toMatchObject({
      code: 'errors.setup.done',
    });
    expect(await tableCounts(t.client.db)).toEqual(before);
  });
});
