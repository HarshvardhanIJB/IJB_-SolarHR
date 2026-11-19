import { and, eq, gte, isNull, lte, or, sql } from '@solarhr/db/orm';
import { orgs, roleAssignments, rolePermissions, roles, users, type Executor } from '@solarhr/db';
import { permissionMatches } from './permissions';

export const scopeOrder = ['self', 'team', 'department', 'entity', 'all'] as const;
export type ScopeType = (typeof scopeOrder)[number];

/** One permission the actor holds, with the scope it holds it in. */
export interface Grant {
  /** Permission key or wildcard pattern. */
  permission: string;
  scopeType: ScopeType;
  /** Legal entity id (entity) or department id (department); null otherwise. */
  scopeRef: string | null;
  /** For department scope: the department and all its descendants. */
  departmentIds: readonly string[];
  roleKey: string;
}

export interface RequestMeta {
  requestId?: string | undefined;
  ipAddress?: string | undefined;
  userAgent?: string | undefined;
}

/** Who is acting. Built once per request by `loadActor` (or `systemActor` for jobs and seed). */
export interface Actor {
  kind: 'user' | 'system';
  orgId: string;
  /** Null for the system actor. */
  userId: string | null;
  userType: 'staff' | 'candidate' | null;
  /** False for unknown or disabled users; such actors hold no grants. */
  active: boolean;
  grants: readonly Grant[];
  request?: RequestMeta | undefined;
}

/** Grants that cover `permission`. Empty means the actor lacks it entirely. */
export function grantsFor(actor: Actor, permission: string): Grant[] {
  return actor.grants.filter((grant) => permissionMatches(grant.permission, permission));
}

export function hasPermission(actor: Actor, permission: string): boolean {
  return grantsFor(actor, permission).length > 0;
}

/** A trusted actor for jobs, migrations of data and seed: every permission, org-wide. */
export function systemActor(orgId: string, request?: RequestMeta): Actor {
  return {
    kind: 'system',
    orgId,
    userId: null,
    userType: null,
    active: true,
    grants: [
      { permission: '*', scopeType: 'all', scopeRef: null, departmentIds: [], roleKey: 'system' },
    ],
    request,
  };
}

/** Today's date (YYYY-MM-DD) in an IANA time zone. */
export function businessDate(timezone: string, at: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function narrow(assigned: ScopeType, limit: 'team' | 'self' | null): ScopeType {
  if (!limit) return assigned;
  return scopeOrder.indexOf(limit) < scopeOrder.indexOf(assigned) ? limit : assigned;
}

/**
 * Loads the actor for a signed-in user: role assignments effective today (org time zone),
 * their permissions, and department subtrees. Runs as a trusted read on the owner connection.
 * A disabled user, or a user of another org, gets no grants.
 */
export async function loadActor(
  db: Executor,
  input: { orgId: string; userId: string; request?: RequestMeta; on?: string },
): Promise<Actor> {
  const [user] = await db
    .select({ userType: users.userType, status: users.status, timezone: orgs.timezone })
    .from(users)
    .innerJoin(orgs, eq(orgs.id, users.orgId))
    .where(and(eq(users.id, input.userId), eq(users.orgId, input.orgId)));

  const base = {
    kind: 'user' as const,
    orgId: input.orgId,
    userId: input.userId,
    userType: user?.userType ?? null,
    active: user?.status === 'active',
    request: input.request,
  };
  if (!user || !base.active) return { ...base, grants: [] };

  const on = input.on ?? businessDate(user.timezone);
  const rows = await db
    .select({
      permission: rolePermissions.permission,
      scopeLimit: rolePermissions.scopeLimit,
      scopeType: roleAssignments.scopeType,
      scopeRef: roleAssignments.scopeRef,
      roleKey: roles.key,
    })
    .from(roleAssignments)
    .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
    .where(
      and(
        eq(roleAssignments.orgId, input.orgId),
        eq(roles.orgId, input.orgId),
        eq(roleAssignments.userId, input.userId),
        lte(roleAssignments.effectiveFrom, on),
        or(isNull(roleAssignments.effectiveTo), gte(roleAssignments.effectiveTo, on)),
      ),
    );

  const departmentRoots = [
    ...new Set(
      rows
        .filter((row) => narrow(row.scopeType, row.scopeLimit) === 'department' && row.scopeRef)
        .map((row) => row.scopeRef as string),
    ),
  ];
  const subtrees = await departmentSubtrees(db, input.orgId, departmentRoots);

  const grants: Grant[] = rows.map((row) => {
    const scopeType = narrow(row.scopeType, row.scopeLimit);
    const scopeRef = scopeType === 'entity' || scopeType === 'department' ? row.scopeRef : null;
    return {
      permission: row.permission,
      scopeType,
      scopeRef,
      departmentIds: scopeType === 'department' && scopeRef ? (subtrees.get(scopeRef) ?? []) : [],
      roleKey: row.roleKey,
    };
  });
  return { ...base, grants };
}

/** Each root department id mapped to itself plus all descendants (same org only). */
async function departmentSubtrees(
  db: Executor,
  orgId: string,
  roots: string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>();
  if (roots.length === 0) return result;
  const rows = await db.execute<{ root: string; id: string }>(sql`
    with recursive tree(root, id) as (
      select d.id, d.id from departments d
       where d.org_id = ${orgId} and d.id in (${sql.join(
         roots.map((root) => sql`${root}::uuid`),
         sql`, `,
       )})
      union
      select tree.root, child.id from departments child
        join tree on child.parent_id = tree.id
       where child.org_id = ${orgId}
    )
    select root, id from tree`);
  for (const row of rows.rows) {
    const list = result.get(row.root) ?? [];
    list.push(row.id);
    result.set(row.root, list);
  }
  return result;
}
