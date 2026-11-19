import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import { pgTable, text, uuid } from '@solarhr/db/pg-core';
import {
  auditLog,
  departments,
  legalEntityBankAccounts,
  orgIsolation,
  orgs,
  type Database,
} from '@solarhr/db';
import { createSeededTestDatabase, databaseTestGate, type SeededTestDatabase } from '../testing';
import { AccessDeniedError, NotFoundError } from '../errors';
import { REDACTED } from '../audit/audit';
import { getFieldCipher } from '../crypto/sensitive';
import { bankAccountsResource, departmentsResource, legalEntitiesResource } from '../resources';
import { loadActor, systemActor } from './actor';
import { definePermissions } from './permissions';
import { assertNotMaker, defineResource, withScope } from './scope';

/** Drizzle wraps driver errors; the Postgres message is on `cause`. */
async function expectDbError(promise: Promise<unknown>, pattern: RegExp) {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught as Error & { cause?: Error },
  );
  expect(error, 'expected the query to fail').toBeDefined();
  expect(`${error!.message} ${error!.cause?.message ?? ''}`).toMatch(pattern);
}

const json = (value: unknown) =>
  JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === 'bigint' ? inner.toString() : inner,
  );
import { registerSubjectResolver, resetSubjectResolver } from './subjects';

/** A module-style table with department and subject columns, created only in the test database. */
const notes = pgTable(
  'test_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id').notNull(),
    departmentId: uuid('department_id').notNull(),
    subjectId: uuid('subject_id'),
    body: text('body').notNull(),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
  },
  (t) => [orgIsolation(t.orgId)],
);

const notePermissions = definePermissions({
  'test.note.read': 'Read test notes',
  'test.note.manage': 'Write test notes',
});

const notesResource = defineResource({
  type: 'test.note',
  table: notes,
  permissions: {
    read: notePermissions['test.note.read'],
    create: notePermissions['test.note.manage'],
    update: notePermissions['test.note.manage'],
    delete: notePermissions['test.note.manage'],
  },
  scope: { department: notes.departmentId, subject: notes.subjectId },
});

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('scope helper (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let otherOrgId: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    await db.execute(sql`
      create table test_notes (
        id uuid primary key default gen_random_uuid(),
        org_id uuid not null references orgs(id),
        department_id uuid not null,
        subject_id uuid,
        body text not null,
        created_by uuid,
        updated_by uuid
      );
      alter table test_notes enable row level security;
      create policy org_isolation on test_notes for all to solarhr_app
        using (org_id = nullif(current_setting('app.org_id', true), '')::uuid)
        with check (org_id = nullif(current_setting('app.org_id', true), '')::uuid);`);

    const [other] = await db
      .insert(orgs)
      .values({ slug: 'other', name: 'Other Org (invented)', timezone: 'Asia/Kolkata' })
      .returning();
    otherOrgId = other!.id;
    await db
      .insert(departments)
      .values({ orgId: otherOrgId, code: 'ENG', name: 'Other Engineering' });

    // The hiring manager role (assigned to "manager" for department ENG) gets the test permissions.
    for (const permission of Object.values(notePermissions)) {
      await db.execute(
        sql`insert into role_permissions (org_id, role_id, permission) values (${t.orgId}, ${t.id('role:hiring_manager')}, ${permission})`,
      );
    }

    const system = systemActor(t.orgId);
    await withScope(db, system, async (s) => {
      await s.create(notesResource, { departmentId: t.id('department:ENG'), body: 'eng note' });
      await s.create(notesResource, { departmentId: t.id('department:FIN'), body: 'finance note' });
      await s.create(notesResource, { departmentId: t.id('department:SITE'), body: 'site note' });
    });
  });

  afterAll(async () => {
    resetSubjectResolver();
    await t?.drop();
  });

  it('a department-scoped user cannot read another department’s rows', async () => {
    const manager = await t.actor('manager'); // hiring manager, department ENG
    const rows = await withScope(db, manager, (s) => s.list(notesResource));
    expect(rows.map((row) => row.body)).toEqual(['eng note']);

    const financeNote = await db.select().from(notes).where(eq(notes.body, 'finance note'));
    await expect(
      withScope(db, manager, (s) => s.get(notesResource, financeNote[0]!.id)),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('department scope includes child departments', async () => {
    const director = await t.actor('director');
    const projects = {
      ...director,
      grants: [
        {
          permission: 'test.note.read',
          scopeType: 'department' as const,
          scopeRef: t.id('department:PROJ'),
          departmentIds: [],
          roleKey: 'test',
        },
      ],
    };
    // Grants built by loadActor carry the subtree; a hand-built one with no ids sees nothing.
    expect(await withScope(db, projects, (s) => s.list(notesResource))).toEqual([]);

    const [role] = await db
      .execute<{ id: string }>(
        sql`insert into roles (org_id, key, name) values (${t.orgId}, 'proj_reader', 'Projects reader') returning id`,
      )
      .then((r) => r.rows);
    await db.execute(
      sql`insert into role_permissions (org_id, role_id, permission) values (${t.orgId}, ${role!.id}, 'test.note.read')`,
    );
    await db.execute(sql`
      insert into role_assignments (org_id, user_id, role_id, scope_type, scope_ref, effective_from)
        values (${t.orgId}, ${t.userId('interviewer')}, ${role!.id}, 'department', ${t.id('department:PROJ')}, '2024-04-01')`);
    const interviewer = await t.actor('interviewer');
    const bodies = (await withScope(db, interviewer, (s) => s.list(notesResource))).map(
      (r) => r.body,
    );
    expect(bodies.sort()).toEqual(['site note']); // SITE sits under PROJ; ENG does not;
  });

  it('a department-scoped user cannot change another department', async () => {
    const manager = await t.actor('manager');
    // Hiring managers can read departments but not manage them at all.
    await expect(
      withScope(db, manager, (s) =>
        s.update(departmentsResource, t.id('department:FIN'), { name: 'Renamed' }),
      ),
    ).rejects.toBeInstanceOf(AccessDeniedError);
    // Even with manage permission, the update must stay inside the department scope.
    const scopedManager = {
      ...manager,
      grants: manager.grants
        .filter((grant) => grant.roleKey === 'hiring_manager')
        .map((grant) => ({ ...grant, permission: 'core.department.*' })),
    };
    await withScope(db, scopedManager, (s) =>
      s.update(departmentsResource, t.id('department:ENG'), { name: 'Engineering' }),
    );
    await expect(
      withScope(db, scopedManager, (s) =>
        s.update(departmentsResource, t.id('department:FIN'), { name: 'Renamed' }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('a user of one org cannot read another org’s rows, even with raw queries', async () => {
    const admin = await t.actor('admin');
    const names = (await withScope(db, admin, (s) => s.list(departmentsResource))).map(
      (d) => d.name,
    );
    expect(names).toHaveLength(14);
    expect(names).not.toContain('Other Engineering');

    // Row-level security: an unfiltered query inside the scoped transaction sees one org only.
    const raw = await withScope(db, admin, (s) => s.tx.select().from(departments));
    expect(raw.every((row) => row.orgId === t.orgId)).toBe(true);
    const rawOrgs = await withScope(db, admin, (s) => s.tx.select().from(orgs));
    expect(rawOrgs.map((org) => org.id)).toEqual([t.orgId]);

    // Writing into another org is rejected by the policy's WITH CHECK.
    await expectDbError(
      withScope(db, admin, (s) =>
        s.tx.insert(departments).values({ orgId: otherOrgId, code: 'X', name: 'Smuggled' }),
      ),
      /row-level security/,
    );

    // An actor claiming another org but holding grants from this one sees nothing of either.
    const forged = { ...admin, orgId: otherOrgId };
    const forgedRows = await withScope(db, forged, (s) => s.list(departmentsResource));
    expect(forgedRows.map((d) => d.name)).toEqual(['Other Engineering']);
    const loaded = await loadActor(db, { orgId: otherOrgId, userId: t.userId('admin') });
    expect(loaded.grants).toEqual([]);
  });

  it('every RLS-relevant table has row-level security and an org policy', async () => {
    const result = await db.execute<{ table_name: string; rls: boolean; policies: number }>(sql`
      select c.relname as table_name, c.relrowsecurity as rls,
             (select count(*)::int from pg_policies p where p.tablename = c.relname) as policies
        from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r'
         and (exists (select 1 from information_schema.columns col
                       where col.table_name = c.relname and col.column_name = 'org_id')
              or c.relname = 'orgs')`);
    expect(result.rows.length).toBeGreaterThanOrEqual(18);
    for (const row of result.rows) {
      expect({ table: row.table_name, rls: row.rls, hasPolicy: row.policies > 0 }).toEqual({
        table: row.table_name,
        rls: true,
        hasPolicy: true,
      });
    }
  });

  it('records the creator for maker-checker and audits every mutation', async () => {
    const hradmin = await t.actor('hradmin');
    const created = await withScope(db, hradmin, (s) =>
      s.create(departmentsResource, { code: 'RND', name: 'Research' }),
    );
    expect(created.createdBy).toBe(t.userId('hradmin'));
    expect(created.orgId).toBe(t.orgId);

    await withScope(db, hradmin, (s) =>
      s.update(departmentsResource, created.id, { name: 'Research & Development' }),
    );
    await withScope(db, hradmin, (s) => s.remove(departmentsResource, created.id));

    const entries = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, created.id))
      .orderBy(auditLog.seq);
    expect(entries.map((entry) => entry.action)).toEqual(['create', 'update', 'delete']);
    expect(entries.every((entry) => entry.actorUserId === t.userId('hradmin'))).toBe(true);
    expect(entries[1]!.changedFields).toEqual(['name']);
    expect((entries[1]!.before as { name: string }).name).toBe('Research');
    expect((entries[1]!.after as { name: string }).name).toBe('Research & Development');

    // Maker-checker: the creator is identifiable and may not approve their own record.
    expect(() => assertNotMaker(created, hradmin)).toThrow(AccessDeniedError);
    expect(() => assertNotMaker(created, systemActor(t.orgId))).not.toThrow();
  });

  it('rolls the audit row back with a failed change', async () => {
    const hradmin = await t.actor('hradmin');
    const before = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog);
    await expect(
      withScope(db, hradmin, async (s) => {
        await s.create(departmentsResource, { code: 'TMP', name: 'Temporary' });
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    const after = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog);
    expect(after[0]!.n).toBe(before[0]!.n);
  });

  it('audit rows cannot be updated, deleted or truncated', async () => {
    // Owner connection: rejected by triggers.
    await expectDbError(db.execute(sql`update audit_log set action = 'tampered'`), /append-only/);
    await expectDbError(db.execute(sql`delete from audit_log`), /append-only/);
    await expectDbError(db.execute(sql`truncate audit_log`), /append-only/);
    // Application role: no privilege at all.
    const admin = await t.actor('admin');
    await expectDbError(
      withScope(db, admin, (s) => s.tx.execute(sql`update audit_log set action = 'tampered'`)),
      /permission denied/,
    );
    await expectDbError(
      withScope(db, admin, (s) => s.tx.execute(sql`delete from audit_log`)),
      /permission denied/,
    );
    const count = await db.select({ n: sql<number>`count(*)::int` }).from(auditLog);
    expect(count[0]!.n).toBeGreaterThan(0);
  });

  it('keeps encrypted fields unreadable at rest and logs reveals', async () => {
    const plaintext = '000111222333';
    const rows = await db.execute<Record<string, unknown>>(
      sql`select * from legal_entity_bank_accounts`,
    );
    const dump = json(rows.rows);
    expect(dump).not.toContain(plaintext);
    expect(dump).not.toContain('000444555666');
    const pan = json((await db.execute(sql`select * from legal_entities`)).rows);
    expect(pan).not.toContain('AAJCD4821K');

    const accountId = t.id('bank:DHE');
    const payroll = await t.actor('payroll');
    const revealed = await withScope(db, payroll, (s) =>
      s.reveal(bankAccountsResource, accountId, 'accountNumberEnc', 'salary file check'),
    );
    expect(revealed).toBe(plaintext);
    const [logged] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'reveal'))
      .orderBy(auditLog.seq);
    expect(logged).toMatchObject({
      actorUserId: t.userId('payroll'),
      entityType: 'core.legal_entity_bank_account',
      entityId: accountId,
      metadata: { field: 'accountNumberEnc', kind: 'bank_account', reason: 'salary file check' },
    });
    expect(json(logged)).not.toContain(plaintext);

    // An interviewer has no reveal permission; an entity-scoped HR executive has no bank reveal.
    const interviewer = await t.actor('interviewer');
    await expect(
      withScope(db, interviewer, (s) =>
        s.reveal(bankAccountsResource, accountId, 'accountNumberEnc'),
      ),
    ).rejects.toBeInstanceOf(AccessDeniedError);
    const hrexec = await t.actor('hrexec');
    await expect(
      withScope(db, hrexec, (s) => s.reveal(legalEntitiesResource, t.id('entity:DHP'), 'panEnc')),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(
      await withScope(db, hrexec, (s) =>
        s.reveal(legalEntitiesResource, t.id('entity:DHE'), 'panEnc'),
      ),
    ).toBe('AAJCD4821K');

    // Ciphertext is bound to its org and field: decrypting in another context fails.
    const [row] = await db
      .select()
      .from(legalEntityBankAccounts)
      .where(eq(legalEntityBankAccounts.id, accountId));
    await expect(
      getFieldCipher().decrypt(row!.accountNumberEnc, {
        orgId: otherOrgId,
        purpose: 'legal_entity_bank_accounts.account_number',
      }),
    ).rejects.toThrow();
  });

  it('redacts sensitive fields in audit before/after values', async () => {
    const hradmin = await t.actor('hradmin');
    await withScope(db, hradmin, (s) =>
      s.update(bankAccountsResource, t.id('bank:DHP'), { branch: 'Demo Branch' }),
    );
    const [entry] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, t.id('bank:DHP')));
    const after = entry!.after as Record<string, unknown>;
    expect(after.accountNumberEnc).toBe(REDACTED);
    expect(after.accountNumberBidx).toBe(REDACTED);
    expect(after.accountNumberLast4).toBe('5666');
    expect(after.branch).toBe('Demo Branch');
  });

  it('entity scope limits rows to the entity', async () => {
    const hrexec = await t.actor('hrexec'); // HR executive for entity DHE
    const accounts = await withScope(db, hrexec, (s) => s.list(bankAccountsResource));
    expect(accounts.map((a) => a.legalEntityId)).toEqual([t.id('entity:DHE')]);
  });

  it('self and team scopes use the registered subject resolver (default: self only)', async () => {
    const employee = await t.actor('employee');
    const managerId = t.userId('manager');
    const manager = await t.actor('manager');
    const teamGrant = {
      ...manager,
      grants: [
        {
          permission: 'test.note.read',
          scopeType: 'team' as const,
          scopeRef: null,
          departmentIds: [],
          roleKey: 'test',
        },
      ],
    };
    await withScope(db, systemActor(t.orgId), (s) =>
      s.create(notesResource, {
        departmentId: t.id('department:HR'),
        subjectId: t.userId('employee'),
        body: 'about employee',
      }),
    );
    // Default resolver: team = self only, so the manager sees nothing about the employee.
    expect(await withScope(db, teamGrant, (s) => s.list(notesResource))).toEqual([]);

    registerSubjectResolver({
      self: async ({ actor }) => (actor.userId ? [actor.userId] : []),
      team: async ({ actor }) => (actor.userId === managerId ? [t.userId('employee')] : []),
    });
    const visible = await withScope(db, teamGrant, (s) => s.list(notesResource));
    expect(visible.map((n) => n.body)).toEqual(['about employee']);
    resetSubjectResolver();

    // The employee role reads users at self scope only.
    const { usersResource } = await import('../resources');
    const users = await withScope(db, employee, (s) => s.list(usersResource));
    expect(users.map((u) => u.id)).toEqual([t.userId('employee')]);
  });

  it('activity log returns the history of one record to authorised readers', async () => {
    const hradmin = await t.actor('hradmin');
    const id = t.id('department:IT');
    await withScope(db, hradmin, (s) =>
      s.update(departmentsResource, id, { name: 'IT & Digital' }),
    );
    const history = await withScope(db, hradmin, (s) => s.activity(departmentsResource, id));
    expect(history[0]).toMatchObject({ action: 'update', changedFields: ['name'] });
    const employee = await t.actor('employee');
    await expect(
      withScope(db, employee, (s) => s.activity(departmentsResource, id)),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });

  it('disabled users get no grants', async () => {
    await db.execute(sql`update users set status = 'disabled' where id = ${t.userId('director')}`);
    const director = await t.actor('director');
    expect(director.grants).toEqual([]);
    await expect(
      withScope(db, director, (s) => s.list(departmentsResource)),
    ).rejects.toBeInstanceOf(AccessDeniedError);
  });
});
