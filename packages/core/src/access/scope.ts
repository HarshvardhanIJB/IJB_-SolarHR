import { and, eq, inArray, or, sql, type SQL } from '@solarhr/db/orm';
import type { AnyPgColumn, PgTable } from '@solarhr/db/pg-core';
import type { Database, Transaction } from '@solarhr/db';
import { AccessDeniedError, NotFoundError, ValidationError } from '../errors';
import { listAuditFor, writeAudit, type AuditEntry, type AuditRow } from '../audit/audit';
import { getFieldCipher, revealPermission, type SensitiveKind } from '../crypto/sensitive';
import type { FieldCipher } from '../crypto/field-cipher';
import { grantsFor, type Actor, type Grant } from './actor';
import { corePermissions } from './permissions';
import { getSubjectResolver } from './subjects';

/*
 * The authorisation choke point. Every read and write of org data goes through `withScope`:
 *
 *   const rows = await withScope(db, actor, (s) => s.list(departmentsResource));
 *   await withScope(db, actor, (s) => s.update(departmentsResource, id, { name }));
 *
 * Inside, the transaction runs as `solarhr_app` with `app.org_id` set, so Postgres row-level
 * security confines every query (even raw `s.tx` ones) to the actor's org. On top of that the
 * session applies the actor's scope (all / entity / department / team / self) per permission,
 * stamps org and maker columns, and writes an audit row for every mutation in the same transaction.
 */

/** A table the scope helper can manage: it must have `id` and `org_id` columns. */
export type ScopedTable = PgTable & { id: AnyPgColumn; orgId: AnyPgColumn };

export interface SensitiveField {
  kind: SensitiveKind;
  /** Encryption purpose (`<table>.<field>`), also passed to `sealSensitive`. */
  purpose: string;
}

export interface ResourceDef<T extends ScopedTable = ScopedTable> {
  /** Audit entity type, e.g. `core.department`. */
  type: string;
  table: T;
  permissions: {
    read: string;
    create: string;
    update: string;
    delete: string;
  };
  /** Columns that place a row in each scope. A scope with no column never matches. */
  scope: {
    entity?: AnyPgColumn;
    department?: AnyPgColumn;
    /** Compared with the ids from the SubjectResolver (self / team). */
    subject?: AnyPgColumn;
  };
  /** Reference data: holding the read permission at any scope reads every row of the org. */
  orgWideRead?: boolean;
  /** Encrypted columns (property name → kind). Redacted in audit, revealable with permission. */
  sensitive?: Partial<Record<keyof T['$inferSelect'] & string, SensitiveField>>;
}

export function defineResource<T extends ScopedTable>(def: ResourceDef<T>): ResourceDef<T> {
  return def;
}

type Row<T extends ScopedTable> = T['$inferSelect'];
type Insert<T extends ScopedTable> = Omit<
  T['$inferInsert'],
  'id' | 'orgId' | 'createdBy' | 'updatedBy' | 'createdAt' | 'updatedAt'
> & { id?: string };
type Patch<T extends ScopedTable> = Partial<Insert<T>>;

export interface ListOptions {
  where?: SQL | undefined;
  orderBy?: (SQL | AnyPgColumn)[];
  limit?: number;
  offset?: number;
}

/** Property name of each column of a table (Drizzle keys), e.g. `legalEntityId`. */
function columnKey(table: PgTable, column: AnyPgColumn): string {
  for (const [key, candidate] of Object.entries(table as unknown as Record<string, unknown>)) {
    if (candidate === column) return key;
  }
  throw new Error(`Column ${column.name} is not on this table`);
}

function hasColumn(table: PgTable, key: string): boolean {
  const candidate = (table as unknown as Record<string, unknown>)[key];
  return typeof candidate === 'object' && candidate !== null && 'columnType' in candidate;
}

export class ScopedSession {
  private subjectCache = new Map<'self' | 'team', Promise<readonly string[]>>();

  constructor(
    /** The RLS-confined transaction, for queries the helpers below do not cover. */
    readonly tx: Transaction,
    readonly actor: Actor,
    private readonly cipher: FieldCipher,
    /**
     * The database the transaction came from, when the session was opened by withScope. Only for
     * a record that must outlive a rolled-back transaction (a refused attempt, as a security signal).
     */
    readonly db?: Database,
  ) {}

  private subjects(kind: 'self' | 'team'): Promise<readonly string[]> {
    let pending = this.subjectCache.get(kind);
    if (!pending) {
      const resolver = getSubjectResolver();
      pending =
        kind === 'self'
          ? resolver.self({ db: this.tx, actor: this.actor })
          : // One after another: both read on this transaction's one connection.
            resolver
              .self({ db: this.tx, actor: this.actor })
              .then(async (self) => [
                ...new Set([
                  ...self,
                  ...(await resolver.team({ db: this.tx, actor: this.actor })),
                ]),
              ]);
      this.subjectCache.set(kind, pending);
    }
    return pending;
  }

  private requireGrants(permission: string): Grant[] {
    const grants = grantsFor(this.actor, permission);
    if (grants.length === 0) throw new AccessDeniedError();
    return grants;
  }

  /**
   * SQL condition limiting `resource` rows to the org and to the actor's scope for `permission`.
   * Throws AccessDeniedError when the actor lacks the permission altogether.
   */
  async where<T extends ScopedTable>(
    resource: ResourceDef<T>,
    permission: string,
    options: { orgWide?: boolean } = {},
  ): Promise<SQL> {
    const grants = this.requireGrants(permission);
    const org = eq(resource.table.orgId, this.actor.orgId);
    if (options.orgWide || grants.some((grant) => grant.scopeType === 'all')) return org;
    const { entity, department, subject } = resource.scope;
    const parts: SQL[] = [];
    for (const grant of grants) {
      switch (grant.scopeType) {
        case 'entity':
          if (entity && grant.scopeRef) parts.push(eq(entity, grant.scopeRef));
          break;
        case 'department':
          if (department && grant.departmentIds.length > 0) {
            parts.push(inArray(department, [...grant.departmentIds]));
          }
          break;
        case 'team':
        case 'self': {
          if (!subject) break;
          const ids = await this.subjects(grant.scopeType);
          if (ids.length > 0) parts.push(inArray(subject, [...ids]));
          break;
        }
        case 'all':
          break;
      }
    }
    return and(org, parts.length > 0 ? or(...parts) : sql`false`)!;
  }

  /** Same decision as `where`, for a row held in memory (used before inserts and after updates). */
  async allows<T extends ScopedTable>(
    resource: ResourceDef<T>,
    permission: string,
    row: Record<string, unknown>,
  ): Promise<boolean> {
    const grants = grantsFor(this.actor, permission);
    if (grants.length === 0) return false;
    if (row[columnKey(resource.table, resource.table.orgId)] !== this.actor.orgId) return false;
    const value = (column: AnyPgColumn | undefined) =>
      column ? row[columnKey(resource.table, column)] : undefined;
    for (const grant of grants) {
      switch (grant.scopeType) {
        case 'all':
          return true;
        case 'entity':
          if (grant.scopeRef && value(resource.scope.entity) === grant.scopeRef) return true;
          break;
        case 'department': {
          const departmentId = value(resource.scope.department);
          if (typeof departmentId === 'string' && grant.departmentIds.includes(departmentId)) {
            return true;
          }
          break;
        }
        case 'team':
        case 'self': {
          const subjectId = value(resource.scope.subject);
          if (typeof subjectId === 'string') {
            if ((await this.subjects(grant.scopeType)).includes(subjectId)) return true;
          }
          break;
        }
      }
    }
    return false;
  }

  /** Rows of `resource` the actor may read. */
  async list<T extends ScopedTable>(
    resource: ResourceDef<T>,
    options: ListOptions = {},
  ): Promise<Row<T>[]> {
    const scope = await this.where(resource, resource.permissions.read, {
      orgWide: resource.orgWideRead ?? false,
    });
    let query = this.tx
      .select()
      .from(resource.table as PgTable)
      .where(and(scope, options.where))
      .$dynamic();
    if (options.orderBy?.length) query = query.orderBy(...options.orderBy);
    if (options.limit !== undefined) query = query.limit(options.limit);
    if (options.offset !== undefined) query = query.offset(options.offset);
    return (await query) as Row<T>[];
  }

  /** One row by id; NotFoundError when it does not exist or is outside the actor's scope. */
  async get<T extends ScopedTable>(resource: ResourceDef<T>, id: string): Promise<Row<T>> {
    const [row] = await this.list(resource, { where: eq(resource.table.id, id), limit: 1 });
    if (!row) throw new NotFoundError();
    return row;
  }

  /** Locks and returns a row the actor may change with `permission`. */
  private async lockForChange<T extends ScopedTable>(
    resource: ResourceDef<T>,
    permission: string,
    id: string,
  ): Promise<Row<T>> {
    const scope = await this.where(resource, permission);
    const [row] = await this.tx
      .select()
      .from(resource.table as PgTable)
      .where(and(scope, eq(resource.table.id, id)))
      .limit(1)
      .for('update');
    if (!row) throw new NotFoundError();
    return row as Row<T>;
  }

  private sensitiveKeys(resource: ResourceDef): string[] {
    return Object.keys(resource.sensitive ?? {});
  }

  /** Inserts a row in the actor's org (maker columns stamped) and audits it. */
  async create<T extends ScopedTable>(
    resource: ResourceDef<T>,
    values: Insert<T>,
  ): Promise<Row<T>> {
    const { table } = resource;
    const record: Record<string, unknown> = { ...(values as Record<string, unknown>) };
    record.orgId = this.actor.orgId;
    if (hasColumn(table, 'createdBy')) record.createdBy = this.actor.userId;
    if (hasColumn(table, 'updatedBy')) record.updatedBy = this.actor.userId;
    if (!(await this.allows(resource, resource.permissions.create, record))) {
      throw new AccessDeniedError();
    }
    const [row] = await this.tx
      .insert(table as PgTable)
      .values(record as never)
      .returning();
    const created = row as Record<string, unknown>;
    await writeAudit(this.tx, this.actor, {
      action: 'create',
      entityType: resource.type,
      entityId: String(created.id),
      after: created,
      sensitiveKeys: this.sensitiveKeys(resource),
    });
    return created as Row<T>;
  }

  /**
   * Changes a row the actor may update. The row must be in scope before and after the change,
   * so nobody can move a record out of (or into) a scope they do not hold.
   */
  async update<T extends ScopedTable>(
    resource: ResourceDef<T>,
    id: string,
    patch: Patch<T>,
  ): Promise<Row<T>> {
    const { table } = resource;
    const changes: Record<string, unknown> = { ...(patch as Record<string, unknown>) };
    for (const forbidden of ['id', 'orgId', 'createdBy', 'createdAt']) {
      if (forbidden in changes) throw new ValidationError('errors.core.immutableField');
    }
    const before = (await this.lockForChange(resource, resource.permissions.update, id)) as Record<
      string,
      unknown
    >;
    if (hasColumn(table, 'updatedBy')) changes.updatedBy = this.actor.userId;
    if (!(await this.allows(resource, resource.permissions.update, { ...before, ...changes }))) {
      throw new AccessDeniedError();
    }
    const [row] = await this.tx
      .update(table as PgTable)
      .set(changes as never)
      .where(and(eq(table.orgId, this.actor.orgId), eq(table.id, id)))
      .returning();
    const after = row as Record<string, unknown>;
    await writeAudit(this.tx, this.actor, {
      action: 'update',
      entityType: resource.type,
      entityId: id,
      before,
      after,
      sensitiveKeys: this.sensitiveKeys(resource),
    });
    return after as Row<T>;
  }

  /** Deletes a row the actor may delete and audits the old values. */
  async remove<T extends ScopedTable>(resource: ResourceDef<T>, id: string): Promise<void> {
    const { table } = resource;
    const before = await this.lockForChange(resource, resource.permissions.delete, id);
    await this.tx
      .delete(table as PgTable)
      .where(and(eq(table.orgId, this.actor.orgId), eq(table.id, id)));
    await writeAudit(this.tx, this.actor, {
      action: 'delete',
      entityType: resource.type,
      entityId: id,
      before: before as Record<string, unknown>,
      sensitiveKeys: this.sensitiveKeys(resource),
    });
  }

  /** Writes a custom audit entry (e.g. a status transition) in this transaction. */
  async audit(entry: AuditEntry) {
    return writeAudit(this.tx, this.actor, entry);
  }

  /**
   * Decrypts one sensitive field. Requires read access to the row and `sensitive.<kind>.reveal`
   * in a scope that covers it; writes a `reveal` audit entry (without the value).
   */
  async reveal<T extends ScopedTable>(
    resource: ResourceDef<T>,
    id: string,
    field: keyof T['$inferSelect'] & string,
    reason?: string,
  ): Promise<string | null> {
    const definition = resource.sensitive?.[field];
    if (!definition) throw new ValidationError('errors.core.notSensitive');
    const readScope = await this.where(resource, resource.permissions.read, {
      orgWide: resource.orgWideRead ?? false,
    });
    const revealScope = await this.where(resource, revealPermission(definition.kind));
    const [row] = await this.tx
      .select()
      .from(resource.table as PgTable)
      .where(and(readScope, revealScope, eq(resource.table.id, id)))
      .limit(1);
    if (!row) throw new NotFoundError();
    const envelope = (row as Record<string, unknown>)[field];
    await writeAudit(this.tx, this.actor, {
      action: 'reveal',
      entityType: resource.type,
      entityId: id,
      metadata: { field, kind: definition.kind, ...(reason ? { reason } : {}) },
    });
    if (typeof envelope !== 'string') return null;
    return this.cipher.decrypt(envelope, { orgId: this.actor.orgId, purpose: definition.purpose });
  }

  /** Audit history of one record. Needs read access to the record and `core.audit.read`. */
  async activity<T extends ScopedTable>(
    resource: ResourceDef<T>,
    id: string,
    limit?: number,
  ): Promise<AuditRow[]> {
    const auditScope = await this.where(resource, corePermissions['core.audit.read']);
    const [visible] = await this.tx
      .select({ id: resource.table.id })
      .from(resource.table as PgTable)
      .where(
        and(
          auditScope,
          eq(resource.table.id, id),
          await this.where(resource, resource.permissions.read, {
            orgWide: resource.orgWideRead ?? false,
          }),
        ),
      )
      .limit(1);
    if (!visible) throw new NotFoundError();
    return listAuditFor(this.tx, {
      orgId: this.actor.orgId,
      entityType: resource.type,
      entityId: id,
      ...(limit === undefined ? {} : { limit }),
    });
  }
}

/**
 * Runs `work` in a transaction confined to the actor's org by row-level security, with a
 * ScopedSession for scope-checked, audited reads and writes. Everything commits or rolls back
 * together, audit rows included.
 */
export async function withScope<R>(
  db: Database,
  actor: Actor,
  work: (session: ScopedSession) => Promise<R>,
  options: { cipher?: FieldCipher } = {},
): Promise<R> {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('app.org_id', ${actor.orgId}, true), set_config('app.user_id', ${actor.userId ?? ''}, true)`,
    );
    await tx.execute(sql`set local role solarhr_app`);
    return work(new ScopedSession(tx, actor, options.cipher ?? getFieldCipher(), db));
  });
}

/**
 * Maker-checker guard: the user who created a record may not approve it.
 * The approval engine (later package) calls this; modules may call it directly.
 */
export function assertNotMaker(record: { createdBy?: string | null }, actor: Actor): void {
  if (actor.userId !== null && record.createdBy === actor.userId) {
    throw new AccessDeniedError('errors.core.makerChecker');
  }
}
