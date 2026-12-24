import { and, eq, sql } from '@solarhr/db/orm';
import { legalEntities, locations, type Executor } from '@solarhr/db';
import { ConflictError, ValidationError } from '../errors';

/*
 * Closed legal entities and locations, and what is in the way of closing one.
 *
 * `closed_on` is the LAST day an entity or location is in use. A record dated on that day is
 * allowed; a record dated after it is refused (`closed_on < date`). Both sides of the boundary
 * are tested.
 */

type Lock = 'share' | 'update';

/**
 * Refuses a new record on a legal entity that was closed before `date`. The server does this
 * whatever a picker shows. A module passes its own error code so the message reads in its own
 * words. `lock` holds the entity row until the transaction ends, so a close approved at the same
 * moment cannot slip in between the check and the record.
 */
export async function assertEntityOpenOn(
  ex: Executor,
  orgId: string,
  entityId: string | null | undefined,
  date: string,
  code = 'errors.company.entityClosedOn',
  lock: Lock = 'share',
): Promise<void> {
  if (!entityId) return;
  const [entity] = await ex
    .select({ closedOn: legalEntities.closedOn })
    .from(legalEntities)
    .where(and(eq(legalEntities.orgId, orgId), eq(legalEntities.id, entityId)))
    .for(lock);
  if (entity?.closedOn && entity.closedOn < date) throw new ValidationError(code);
}

/** The same for a location. */
export async function assertLocationOpenOn(
  ex: Executor,
  orgId: string,
  locationId: string | null | undefined,
  date: string,
  code = 'errors.company.locationClosedOn',
  lock: Lock = 'share',
): Promise<void> {
  if (!locationId) return;
  const [location] = await ex
    .select({ closedOn: locations.closedOn })
    .from(locations)
    .where(and(eq(locations.orgId, orgId), eq(locations.id, locationId)))
    .for(lock);
  if (location?.closedOn && location.closedOn < date) throw new ValidationError(code);
}

// ── what uses an entity or a location ────────────────────────────────────────────────────────────

export interface DependentCount {
  /** Database table that holds the records. */
  table: string;
  count: number;
}

/** Tables that belong to the entity itself or only record requests about it: they never count as use. */
const NOT_USE = new Set([
  'legal_entity_registrations',
  'legal_entity_bank_accounts',
  'company_change_requests',
  'approval_requests',
]);

/**
 * Counts, per table, the records that point at an entity (`legal_entity_id`) or a location
 * (`location_id`) of this organisation. Found from the column name so new modules are included.
 * Two kinds of reference have another name and are counted by hand: a holiday calendar's
 * `scope_ref` (text) and an entity-scoped role assignment's `scope_ref`.
 */
async function referencing(
  ex: Executor,
  column: 'legal_entity_id' | 'location_id',
  orgId: string,
  id: string,
): Promise<DependentCount[]> {
  const found = await ex.execute<{ table_name: string }>(
    sql`select distinct c.table_name from information_schema.columns c
        join information_schema.tables t
          on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
        where c.table_schema = 'public' and c.column_name = ${column}
          and exists (select 1 from information_schema.columns o
                      where o.table_schema = c.table_schema and o.table_name = c.table_name
                        and o.column_name = 'org_id')
        order by c.table_name`,
  );
  const names = found.rows.map((r) => r.table_name).filter((name) => !NOT_USE.has(name));
  const scopeType = column === 'legal_entity_id' ? 'entity' : 'location';
  const parts = names.map(
    (name) =>
      sql`select ${name}::text as table_name, count(*)::int as n from ${sql.identifier(name)}
          where org_id = ${orgId} and ${sql.identifier(column)} = ${id}`,
  );
  parts.push(
    sql`select 'leave_holiday_calendars'::text as table_name, count(*)::int as n
        from leave_holiday_calendars
        where org_id = ${orgId} and scope_type = ${scopeType} and scope_ref = ${id}`,
  );
  if (column === 'legal_entity_id') {
    parts.push(
      sql`select 'role_assignments'::text as table_name, count(*)::int as n
          from role_assignments
          where org_id = ${orgId} and scope_type = 'entity' and scope_ref = ${id}::uuid
            and (effective_to is null or effective_to >= current_date)`,
    );
  }
  const result = await ex.execute<{ table_name: string; n: number }>(
    sql.join(parts, sql` union all `),
  );
  return result.rows
    .filter((row) => Number(row.n) > 0)
    .map((row) => ({ table: row.table_name, count: Number(row.n) }));
}

export const entityDependents = (ex: Executor, orgId: string, entityId: string) =>
  referencing(ex, 'legal_entity_id', orgId, entityId);

export const locationDependents = (ex: Executor, orgId: string, locationId: string) =>
  referencing(ex, 'location_id', orgId, locationId);

export async function assertUnused(pending: Promise<DependentCount[]>) {
  if ((await pending).length > 0) throw new ConflictError('errors.company.inUse');
}

// ── closing ──────────────────────────────────────────────────────────────────────────────────────

export interface CloseBlockers {
  /** What is in the way, by kind, with how many. */
  blocking: { kind: 'locations' | 'seats' | 'employments' | 'runs'; count: number }[];
  /** The earliest day the record may be closed on: its latest start or last locked run's end. */
  notBefore: string | null;
}

/*
 * Where each status of a payroll run (defined in `@solarhr/db`, PAYROLL_RUN_STATUS_VALUES) falls: not
 * finished (blocks a close), locked (sets the earliest day a close may name) or neither. A test
 * fails unless every status is in exactly one list, so a new status must be placed by someone.
 */
export const OPEN_RUN_STATUSES = ['draft', 'verifying', 'approving', 'approved'] as const;
export const LOCKED_RUN_STATUSES = ['locked', 'paid'] as const;
export const NEITHER_RUN_STATUSES = ['cancelled'] as const;

const inList = (statuses: readonly string[]) =>
  sql`(${sql.join(
    statuses.map((status) => sql`${status}`),
    sql`, `,
  )})`;

/**
 * What is in the way of closing an entity or a location on `closedOn`: open locations (entity),
 * open seats, employments that continue after the day, payroll runs not finished (entity), and the
 * latest employment start or last locked run's period end before which it may not be closed.
 */
export async function closeBlockers(
  ex: Executor,
  orgId: string,
  target: { kind: 'entity' | 'location'; id: string },
  closedOn: string,
): Promise<CloseBlockers> {
  const column = sql.identifier(target.kind === 'entity' ? 'legal_entity_id' : 'location_id');
  const count = async (query: ReturnType<typeof sql>) =>
    Number((await ex.execute<{ n: number }>(query)).rows[0]?.n ?? 0);
  const blocking: CloseBlockers['blocking'] = [];
  if (target.kind === 'entity') {
    const locationsOpen = await count(
      sql`select count(*)::int as n from locations
          where org_id = ${orgId} and legal_entity_id = ${target.id} and active`,
    );
    if (locationsOpen > 0) blocking.push({ kind: 'locations', count: locationsOpen });
  }
  // Every version of a seat in force on or after the day counts, not only the latest one: a seat on
  // this entity that moves to another one next month is still here until then.
  const inForce = sql`pv.${column} = ${target.id}
    and (pv.effective_to is null or pv.effective_to >= ${closedOn}::date)`;
  const seats = await count(
    sql`select count(distinct pv.position_id)::int as n from position_versions pv
        where pv.org_id = ${orgId} and pv.status <> 'closed' and ${inForce}`,
  );
  if (seats > 0) blocking.push({ kind: 'seats', count: seats });
  const employments = await count(
    sql`select count(*)::int as n from employments e
        where e.org_id = ${orgId} and (e.end_date is null or e.end_date > ${closedOn}::date)
          and exists (select 1 from position_versions pv
                      where pv.position_id = e.position_id and ${inForce})`,
  );
  if (employments > 0) blocking.push({ kind: 'employments', count: employments });
  if (target.kind === 'entity') {
    const runs = await count(
      sql`select count(*)::int as n from payroll_runs
          where org_id = ${orgId} and legal_entity_id = ${target.id}
            and status in ${inList(OPEN_RUN_STATUSES)}`,
    );
    if (runs > 0) blocking.push({ kind: 'runs', count: runs });
  }
  const latestStart = (
    await ex.execute<{ d: string | null }>(
      sql`select max(e.start_date)::text as d from employments e
          where e.org_id = ${orgId}
            and exists (select 1 from position_versions pv
                        where pv.position_id = e.position_id and pv.${column} = ${target.id})`,
    )
  ).rows[0]?.d;
  const lastRunEnd =
    target.kind === 'entity'
      ? (
          await ex.execute<{ d: string | null }>(
            sql`select max(period_to)::text as d from payroll_runs
                where org_id = ${orgId} and legal_entity_id = ${target.id}
                  and status in ${inList(LOCKED_RUN_STATUSES)}`,
          )
        ).rows[0]?.d
      : null;
  // Redundant with the employment check for people (an employment that starts after a day ends after
  // it); kept for payroll, where a locked run's period end is the only thing that sets it.
  const notBefore = [latestStart, lastRunEnd]
    .filter((d): d is string => Boolean(d))
    .sort()
    .at(-1);
  return { blocking, notBefore: notBefore ?? null };
}

/**
 * Refuses a close that something is in the way of, naming what and how many in the error code
 * (`errors.company.closeBlocked:seats=3;employments=2`), or a day before the latest start or the
 * last locked run (`errors.company.closeBefore:2026-03-01`).
 */
export async function assertCanClose(
  ex: Executor,
  orgId: string,
  target: { kind: 'entity' | 'location'; id: string },
  closedOn: string,
): Promise<void> {
  const found = await closeBlockers(ex, orgId, target, closedOn);
  if (found.blocking.length > 0) {
    throw new ConflictError(
      `errors.company.closeBlocked:${found.blocking.map((b) => `${b.kind}=${b.count}`).join(';')}`,
    );
  }
  if (found.notBefore && closedOn < found.notBefore) {
    throw new ValidationError(`errors.company.closeBefore:${found.notBefore}`);
  }
}
