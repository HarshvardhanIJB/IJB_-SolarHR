import { and, or, sql, type SQL } from '@solarhr/db/orm';
import { people } from '@solarhr/db';
import { getSubjectResolver, grantsFor, type ScopedSession } from '@solarhr/core';
import { maskPhone } from '@solarhr/module-org';
import { computeCompleteness, type CompletenessKey } from './completeness';
import { peoplePermissions as p } from './permissions';
import { personCondition, today } from './scope';
import { loadSummaries, type PersonStatus, type PersonSummary } from './summary';

/*
 * Directory and people search (PPL-05). The list is every person the viewer may see at either
 * level: HR and payroll see full records, a manager sees the reduced field set for their line.
 * Rows carry the job facts only (never an identifier, bank or family detail); completeness is
 * added for rows the viewer sees at the full level.
 */

export interface DirectoryFilter {
  /** Matches name, work email, employee code, title and department (case-insensitive, all words). */
  q?: string | undefined;
  departmentIds?: string[] | undefined;
  gradeIds?: string[] | undefined;
  legalEntityIds?: string[] | undefined;
  locationIds?: string[] | undefined;
  statuses?: PersonStatus[] | undefined;
  /** Only people whose record has something missing (full-level rows only). */
  incompleteOnly?: boolean | undefined;
  /** Only people whose missing items include this key. */
  missing?: CompletenessKey | undefined;
  limit?: number | undefined;
}

export interface DirectoryRow extends Omit<PersonSummary, 'userId'> {
  /** `full` rows can be opened completely; `basic` rows show the reduced set. */
  level: 'full' | 'basic';
  /** Missing items; null on `basic` rows (a manager does not see what is missing on a record). */
  missing: CompletenessKey[] | null;
  blockingCount: number | null;
}

const words = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);

/** Condition over `people` for everybody the actor may see at either level, plus the full-level set. */
async function visibility(
  s: ScopedSession,
): Promise<{ any: SQL; full: SQL | null; contact: SQL | null }> {
  const parts: SQL[] = [];
  let full: SQL | null = null;
  if (grantsFor(s.actor, p['people.profile.read']).length > 0) {
    full = await personCondition(s, p['people.profile.read']);
    parts.push(full);
  }
  if (grantsFor(s.actor, p['people.profile.basic.read']).length > 0) {
    parts.push(await personCondition(s, p['people.profile.basic.read']));
  }
  const contact =
    grantsFor(s.actor, 'org.person.contact.read').length > 0
      ? await personCondition(s, 'org.person.contact.read')
      : null;
  // A record made before joining (a candidate being onboarded) is not a colleague yet: it stays out
  // of the directory, search and the palette until an employment exists.
  const notPreJoining = sql`not (exists (select 1 from person_pre_joining pj where pj.person_id = ${people.id})
    and not exists (select 1 from employments e where e.person_id = ${people.id}))`;
  return {
    any: parts.length > 0 ? (and(or(...parts), notPreJoining) as SQL) : sql`false`,
    full,
    contact,
  };
}

/** People the actor may see, filtered. Sorted by name. */
export async function listDirectory(
  s: ScopedSession,
  filter: DirectoryFilter = {},
): Promise<DirectoryRow[]> {
  const { any, full, contact } = await visibility(s);
  const summaries = await loadSummaries(s, any, { contact: true });
  const fullIds = full
    ? await s.tx.execute<{ id: string }>(sql`select ${people.id} as id from people where ${full}`)
    : { rows: [] as { id: string }[] };
  const contactIds = contact
    ? await s.tx.execute<{ id: string }>(
        sql`select ${people.id} as id from people where ${contact}`,
      )
    : { rows: [] as { id: string }[] };
  // A person always sees their own contact data.
  const selfIds = await selfPersonIds(s);
  const fullSet = new Set(fullIds.rows.map((row) => row.id));
  const contactSet = new Set([...contactIds.rows.map((row) => row.id), ...selfIds]);

  const wanted = words(filter.q ?? '');
  const rows = summaries.filter((row) => {
    if (filter.departmentIds?.length && !filter.departmentIds.includes(row.departmentId ?? ''))
      return false;
    if (filter.gradeIds?.length && !filter.gradeIds.includes(row.gradeId ?? '')) return false;
    if (filter.legalEntityIds?.length && !filter.legalEntityIds.includes(row.legalEntityId ?? ''))
      return false;
    if (filter.locationIds?.length && !filter.locationIds.includes(row.locationId ?? ''))
      return false;
    if (filter.statuses?.length && !filter.statuses.includes(row.status)) return false;
    if (wanted.length > 0) {
      const haystack = [
        row.fullName,
        row.workEmail,
        row.employeeCode,
        row.title,
        row.department,
        row.positionCode,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!wanted.every((word) => haystack.includes(word))) return false;
    }
    return true;
  });

  const fullRows = rows.filter((row) => fullSet.has(row.personId));
  const completeness = await computeCompleteness(
    s,
    fullRows.map((row) => row.personId),
  );
  let result: DirectoryRow[] = rows.map(({ userId: _userId, ...row }) => {
    const isFull = fullSet.has(row.personId);
    const c = isFull ? completeness.get(row.personId) : undefined;
    return {
      ...row,
      phone: !isFull ? null : contactSet.has(row.personId) ? row.phone : maskPhone(row.phone),
      level: isFull ? 'full' : 'basic',
      missing: c ? c.missing : null,
      blockingCount: c ? c.blocking.length : null,
    };
  });
  if (filter.incompleteOnly)
    result = result.filter((row) => row.missing !== null && row.missing.length > 0);
  if (filter.missing) result = result.filter((row) => row.missing?.includes(filter.missing!));
  return result.slice(0, filter.limit ?? 2000);
}

async function selfPersonIds(s: ScopedSession): Promise<string[]> {
  return [...(await getSubjectResolver().self({ db: s.tx, actor: s.actor }))];
}

/** Quick lookup for the command palette: the first few matches for the typed words. */
export async function searchPeople(
  s: ScopedSession,
  q: string,
  limit = 8,
): Promise<
  Pick<
    DirectoryRow,
    'personId' | 'fullName' | 'employeeCode' | 'title' | 'department' | 'status' | 'level'
  >[]
> {
  if (q.trim().length < 2) return [];
  const rows = await listDirectory(s, { q, limit: 50 });
  return rows
    .filter((row) => row.status !== 'exited')
    .concat(rows.filter((row) => row.status === 'exited'))
    .slice(0, limit)
    .map((row) => ({
      personId: row.personId,
      fullName: row.fullName,
      employeeCode: row.employeeCode,
      title: row.title,
      department: row.department,
      status: row.status,
      level: row.level,
    }));
}

/**
 * Everybody the actor may see, with only what a quick-find list needs (no completeness, no
 * contact data). For the command palette, which filters the list as the user types.
 */
export async function peopleNames(
  s: ScopedSession,
  limit = 1000,
): Promise<
  Pick<
    PersonSummary,
    'personId' | 'fullName' | 'employeeCode' | 'title' | 'department' | 'status'
  >[]
> {
  const { any } = await visibility(s);
  const rows = await loadSummaries(s, any);
  return rows.slice(0, limit).map((row) => ({
    personId: row.personId,
    fullName: row.fullName,
    employeeCode: row.employeeCode,
    title: row.title,
    department: row.department,
    status: row.status,
  }));
}

export interface PersonMatch {
  personId: string;
  fullName: string;
  workEmail: string | null;
  employeeCode: string | null;
  title: string | null;
  department: string | null;
}

/**
 * Global search (UI-07): the first people the actor may see at either level whose name, employee
 * code, work e-mail, designation or department holds every word. Never a phone, a personal e-mail
 * or an identifier. `words` are lower case. Name matches come first, people who left come last; one
 * statement after the scope conditions.
 */
export async function findPeople(
  s: ScopedSession,
  words: readonly string[],
  limit: number,
): Promise<PersonMatch[]> {
  if (
    words.length === 0 ||
    (grantsFor(s.actor, p['people.profile.read']).length === 0 &&
      grantsFor(s.actor, p['people.profile.basic.read']).length === 0)
  ) {
    return [];
  }
  const { any } = await visibility(s);
  const asOf = await today(s.tx, s.actor.orgId);
  const ref = sql`(case when e.start_date > ${asOf}::date then e.start_date
                        else least(coalesce(e.end_date, ${asOf}::date), ${asOf}::date) end)`;
  const text = sql`lower(concat_ws(' ', people.full_name, people.work_email, ed.employee_code, v.title, d.name))`;
  const first = words[0]!;
  const result = await s.tx.execute<{
    person_id: string;
    full_name: string;
    work_email: string | null;
    employee_code: string | null;
    title: string | null;
    department: string | null;
  }>(sql`
    select people.id as person_id, people.full_name, people.work_email, ed.employee_code, v.title,
           d.name as department
      from people
      left join lateral (
        select * from employments x where x.person_id = people.id and x.org_id = people.org_id
         order by x.start_date desc limit 1
      ) e on true
      left join position_versions v
        on v.position_id = e.position_id and v.org_id = people.org_id
       and v.effective_from <= ${ref} and (v.effective_to is null or v.effective_to >= ${ref})
      left join departments d on d.id = v.department_id
      left join employment_details ed on ed.employment_id = e.id
     where ${any} and ${sql.join(
       words.map((word) => sql`strpos(${text}, ${word}) > 0`),
       sql` and `,
     )}
     order by (coalesce(ed.exit_date, e.end_date) < ${asOf}::date) is true,
              case when strpos(lower(people.full_name), ${first}) = 1 then 0
                   when strpos(lower(people.full_name), ${' ' + first}) > 0 then 1
                   when strpos(lower(people.full_name), ${first}) > 0 then 2
                   else 3 end,
              lower(people.full_name), people.id
     limit ${limit}`);
  return result.rows.map((row) => ({
    personId: row.person_id,
    fullName: row.full_name,
    workEmail: row.work_email,
    employeeCode: row.employee_code,
    title: row.title,
    department: row.department,
  }));
}
