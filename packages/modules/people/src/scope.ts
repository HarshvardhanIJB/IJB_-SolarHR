import { and, eq, inArray, or, sql, type SQL } from '@solarhr/db/orm';
import { orgs, people, type Executor } from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  getSubjectResolver,
  grantsFor,
  NotFoundError,
  revealPermission,
  type ScopedSession,
  type SensitiveKind,
} from '@solarhr/core';
import { peoplePermissions as p } from './permissions';

/*
 * Who may see which person. A person has no entity or department column: both come from the seat
 * the person holds (or last held), read live from the position version in force, so a transfer
 * moves the record into the new department's scope at once. Grants are applied per permission:
 *
 *   all                  every person of the organisation
 *   entity / department  persons whose latest employment's seat is in that entity / department
 *   team                 persons below the actor in the reporting line (the subject resolver)
 *   self                 the person linked to the actor's login
 *
 * Out-of-scope people are "not found", never "forbidden", so existence does not leak.
 */

export type PersonRow = typeof people.$inferSelect;

/** Today (YYYY-MM-DD) in the organisation's time zone. */
export async function today(ex: Executor, orgId: string): Promise<string> {
  const [org] = await ex.select({ timezone: orgs.timezone }).from(orgs).where(eq(orgs.id, orgId));
  return businessDate(org?.timezone ?? 'Asia/Kolkata');
}

/**
 * SQL condition over `people` for the persons the actor may reach with `permission`. Throws
 * AccessDeniedError when the actor does not hold the permission at all.
 */
export async function personCondition(s: ScopedSession, permission: string): Promise<SQL> {
  const grants = grantsFor(s.actor, permission);
  if (grants.length === 0) throw new AccessDeniedError();
  const org = eq(people.orgId, s.actor.orgId);
  if (grants.some((grant) => grant.scopeType === 'all')) return org;

  const asOf = await today(s.tx, s.actor.orgId);
  const parts: SQL[] = [];
  const seatConditions: SQL[] = [];
  const resolver = getSubjectResolver();
  const subjects = new Map<'self' | 'team', Promise<readonly string[]>>();
  const subjectIds = (kind: 'self' | 'team') => {
    let pending = subjects.get(kind);
    if (!pending) {
      const self = resolver.self({ db: s.tx, actor: s.actor });
      pending =
        kind === 'self'
          ? self
          : // One after another: both read on the session's one connection.
            self.then(async (own) => [
              ...new Set([...own, ...(await resolver.team({ db: s.tx, actor: s.actor }))]),
            ]);
      subjects.set(kind, pending);
    }
    return pending;
  };

  for (const grant of grants) {
    switch (grant.scopeType) {
      case 'entity':
        if (grant.scopeRef) seatConditions.push(sql`v.legal_entity_id = ${grant.scopeRef}::uuid`);
        break;
      case 'department':
        if (grant.departmentIds.length > 0) {
          seatConditions.push(
            sql`v.department_id in (${sql.join(
              grant.departmentIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          );
        }
        break;
      case 'team':
      case 'self': {
        const ids = await subjectIds(grant.scopeType);
        if (ids.length > 0) parts.push(inArray(people.id, [...ids]));
        break;
      }
      case 'all':
        break;
    }
  }
  if (seatConditions.length > 0) {
    // The reference date is "today" for current staff, the last day for people who left, and the
    // start date for people who have not joined yet.
    parts.push(sql`${people.id} in (
      select e.person_id from employments e
        join position_versions v
          on v.position_id = e.position_id and v.org_id = e.org_id
         and v.effective_from <= (case when e.start_date > ${asOf}::date then e.start_date
                                       else least(coalesce(e.end_date, ${asOf}::date), ${asOf}::date) end)
         and (v.effective_to is null or v.effective_to >= (case when e.start_date > ${asOf}::date then e.start_date
                                       else least(coalesce(e.end_date, ${asOf}::date), ${asOf}::date) end))
       where e.org_id = ${s.actor.orgId}::uuid
         and e.start_date = (select max(e2.start_date) from employments e2 where e2.person_id = e.person_id)
         and (${sql.join(seatConditions, sql` or `)})
    )`);
  }
  return and(org, parts.length > 0 ? or(...parts) : sql`false`)!;
}

/** What the actor may do with one person's record. */
export interface PersonAccess {
  /** `full`: complete record; `basic`: the reduced field set; null: not visible at all. */
  level: 'full' | 'basic' | null;
  /** The person is the actor (their own record). */
  self: boolean;
  /** Phone numbers and similar contact data may be shown unmasked. */
  contact: boolean;
  identifiers: boolean;
  bank: boolean;
  activity: boolean;
  manageProfile: boolean;
  manageEmployment: boolean;
  manageIdentifiers: boolean;
  manageBank: boolean;
  reveal: Record<'aadhaar' | 'pan' | 'bank_account' | 'uan' | 'esic', boolean>;
}

const cache = new WeakMap<ScopedSession, Map<string, Promise<PersonAccess>>>();

const checks = {
  full: p['people.profile.read'],
  basic: p['people.profile.basic.read'],
  contact: 'org.person.contact.read',
  identifiers: p['people.identifier.read'],
  bank: p['people.bank.read'],
  activity: p['people.activity.read'],
  manageProfile: p['people.profile.manage'],
  manageEmployment: p['people.employment.manage'],
  manageIdentifiers: p['people.identifier.manage'],
  manageBank: p['people.bank.manage'],
  aadhaar: revealPermission('aadhaar'),
  pan: revealPermission('pan'),
  bank_account: revealPermission('bank_account'),
  uan: revealPermission('uan'),
  esic: revealPermission('esic'),
} as const;

/** All access decisions for one person in a single query. Cached for the session. */
export function accessTo(s: ScopedSession, personId: string): Promise<PersonAccess> {
  let perSession = cache.get(s);
  if (!perSession) {
    perSession = new Map();
    cache.set(s, perSession);
  }
  let pending = perSession.get(personId);
  if (!pending) {
    pending = computeAccess(s, personId);
    perSession.set(personId, pending);
  }
  return pending;
}

async function computeAccess(s: ScopedSession, personId: string): Promise<PersonAccess> {
  const keys = Object.keys(checks) as (keyof typeof checks)[];
  const columns: SQL[] = [];
  for (const key of keys) {
    const grants = grantsFor(s.actor, checks[key]);
    const alias = sql.raw(`"${key}"`);
    if (grants.length === 0) {
      columns.push(sql`false as ${alias}`);
      continue;
    }
    const condition = await personCondition(s, checks[key]);
    columns.push(
      sql`exists (select 1 from people where people.id = ${personId}::uuid and ${condition}) as ${alias}`,
    );
  }
  // One after another: both read on the session's one connection.
  const self = await getSubjectResolver().self({ db: s.tx, actor: s.actor });
  const result = await s.tx.execute<Record<string, boolean>>(
    sql`select ${sql.join(columns, sql`, `)}`,
  );
  const flags = result.rows[0] ?? {};
  const isSelf = self.includes(personId);
  const level = flags.full ? 'full' : flags.basic ? 'basic' : null;
  return {
    level,
    self: isSelf,
    contact: !!flags.contact || (isSelf && level === 'full'),
    identifiers: level === 'full' && !!flags.identifiers,
    bank: level === 'full' && !!flags.bank,
    activity: level === 'full' && !!flags.activity,
    manageProfile: level === 'full' && !!flags.manageProfile,
    manageEmployment: level === 'full' && !!flags.manageEmployment,
    manageIdentifiers: level === 'full' && !!flags.manageIdentifiers,
    manageBank: level === 'full' && !!flags.manageBank,
    reveal: {
      aadhaar: !!flags.aadhaar,
      pan: !!flags.pan,
      bank_account: !!flags.bank_account,
      uan: !!flags.uan,
      esic: !!flags.esic,
    },
  };
}

/** The person row, when the actor may see the person at all (full or reduced). */
export async function requireVisiblePerson(
  s: ScopedSession,
  personId: string,
): Promise<{ person: PersonRow; access: PersonAccess }> {
  const access = await accessTo(s, personId);
  if (access.level === null) throw new NotFoundError();
  const [person] = await s.tx
    .select()
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), eq(people.id, personId)));
  if (!person) throw new NotFoundError();
  return { person, access };
}

/** Like `requireVisiblePerson`, for work that needs the full record (family, identifiers, edits). */
export async function requireFullPerson(
  s: ScopedSession,
  personId: string,
): Promise<{ person: PersonRow; access: PersonAccess }> {
  const found = await requireVisiblePerson(s, personId);
  if (found.access.level !== 'full') throw new NotFoundError();
  return found;
}

export function assertCan(allowed: boolean): void {
  if (!allowed) throw new AccessDeniedError();
}

export type RevealKind = Extract<
  SensitiveKind,
  'aadhaar' | 'pan' | 'bank_account' | 'uan' | 'esic'
>;
