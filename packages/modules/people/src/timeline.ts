import { sql } from '@solarhr/db/orm';
import { AccessDeniedError, type ScopedSession } from '@solarhr/core';
import { requireVisiblePerson, today } from './scope';

/*
 * Career timeline (PPL-03). One ordered, effective-dated view per person. The built-in source is
 * the organisation data of WP-10 (joins, exits, and every change of title, department, grade,
 * entity, location and reporting manager while the person held a seat). Other modules add sources
 * with `registerTimelineSource`: compensation (salary changes), transfers and promotions and so on
 * register here and need no change in this package. A source the viewer may not read shows as one
 * clearly labelled `restricted` row; when no source is registered, there is no placeholder.
 */

export type TimelineKind =
  | 'joined'
  | 'exited'
  | 'confirmed'
  | 'position'
  | 'title'
  | 'department'
  | 'grade'
  | 'entity'
  | 'location'
  | 'manager'
  | 'restricted'
  | (string & {});

export interface TimelineEntry {
  /** Stable within one build: `<source>:<n>`. */
  id: string;
  /** YYYY-MM-DD, the day the change took effect. */
  date: string;
  kind: TimelineKind;
  /** Source key: `org` for the built-in entries. */
  source: string;
  /** Human-readable source label for labelling (screens translate built-in kinds themselves). */
  sourceLabel: string;
  /** What changed, as plain values for the screen to word: previous and new value. */
  from: string | null;
  to: string | null;
  /** Extra plain-text detail (for example the position a join was into). */
  detail: string | null;
  /** True for a placeholder standing in for data the viewer may not read. */
  placeholder: boolean;
}

export interface TimelineSource {
  key: string;
  label: string;
  /**
   * Entries of one person. Return plain data; the viewer's access is checked by `canRead` first.
   * `date` must be YYYY-MM-DD.
   */
  load(
    s: ScopedSession,
    personId: string,
  ): Promise<Omit<TimelineEntry, 'id' | 'source' | 'sourceLabel' | 'placeholder'>[]>;
  /** Whether this viewer may read the source's entries for this person (default: yes). */
  canRead?(s: ScopedSession, personId: string): Promise<boolean> | boolean;
}

const sources = new Map<string, TimelineSource>();

/** Adds a source of timeline entries. Registering a key again replaces it (idempotent per module). */
export function registerTimelineSource(source: TimelineSource): void {
  sources.set(source.key, source);
}

export function unregisterTimelineSource(key: string): void {
  sources.delete(key);
}

export function listTimelineSources(): TimelineSource[] {
  return [...sources.values()];
}

interface VersionRow extends Record<string, unknown> {
  employment_id: string;
  start_date: string;
  end_date: string | null;
  position_id: string;
  position_code: string;
  from_date: string;
  title: string;
  department: string;
  grade: string;
  entity: string | null;
  location: string | null;
  reports_to_position_id: string | null;
  manager_title: string | null;
  manager_name: string | null;
  date_of_joining: string | null;
  confirmation_date: string | null;
  exit_date: string | null;
  /** True for the closed row of a seat the person has since moved out of (WP-55). */
  earlier_seat: boolean;
}

/**
 * The built-in entries: for each employment, the join, every change between consecutive position
 * versions inside the employment, the confirmation and the exit. The manager is the holder of the
 * reporting seat on the day the version starts (the seat's title when it was vacant).
 */
async function organisationEntries(
  s: ScopedSession,
  personId: string,
): Promise<Omit<TimelineEntry, 'id' | 'source' | 'sourceLabel' | 'placeholder'>[]> {
  const result = await s.tx.execute<VersionRow>(sql`
    select coalesce(e.continued_by_employment_id, e.id) as employment_id,
           e.start_date::text as start_date, e.end_date::text as end_date,
           e.position_id, pos.code as position_code,
           greatest(v.effective_from, e.start_date)::text as from_date,
           v.title, d.name as department, g.code as grade, le.code as entity, l.name as location,
           v.reports_to_position_id,
           mv.title as manager_title, mp.full_name as manager_name,
           ed.date_of_joining::text as date_of_joining, ed.confirmation_date::text as confirmation_date,
           ed.exit_date::text as exit_date,
           e.continued_by_employment_id is not null as earlier_seat
      from employments e
      join positions pos on pos.id = e.position_id
      join position_versions v
        on v.position_id = e.position_id and v.org_id = e.org_id
       and daterange(v.effective_from, v.effective_to, '[]') && daterange(e.start_date, e.end_date, '[]')
      join departments d on d.id = v.department_id
      join grades g on g.id = v.grade_id
      left join legal_entities le on le.id = v.legal_entity_id
      left join locations l on l.id = v.location_id
      left join position_versions mv
        on mv.position_id = v.reports_to_position_id and mv.org_id = e.org_id
       and mv.effective_from <= greatest(v.effective_from, e.start_date)
       and (mv.effective_to is null or mv.effective_to >= greatest(v.effective_from, e.start_date))
      left join employments me
        on me.position_id = v.reports_to_position_id and me.org_id = e.org_id
       and me.start_date <= greatest(v.effective_from, e.start_date)
       and (me.end_date is null or me.end_date >= greatest(v.effective_from, e.start_date))
      left join people mp on mp.id = me.person_id
      left join employment_details ed
        on ed.employment_id = coalesce(e.continued_by_employment_id, e.id)
     where e.org_id = ${s.actor.orgId}::uuid and e.person_id = ${personId}::uuid
     order by e.start_date, v.effective_from`);

  const entries: Omit<TimelineEntry, 'id' | 'source' | 'sourceLabel' | 'placeholder'>[] = [];
  const entry = (
    date: string,
    kind: TimelineKind,
    from: string | null,
    to: string | null,
    detail: string | null = null,
  ) => entries.push({ date, kind, from, to, detail });

  const exits = new Set<string>();
  let previous: VersionRow | null = null;
  let previousEmployment: string | null = null;
  for (const row of result.rows) {
    const manager = row.manager_name ?? (row.manager_title ? `(${row.manager_title})` : null);
    // A seat move keeps one employment: one join, one exit, and a change of position between.
    if (row.employment_id !== previousEmployment) {
      const joined = row.date_of_joining ?? row.start_date;
      entry(joined, 'joined', null, row.title, `${row.position_code} · ${row.department}`);
      if (row.confirmation_date) entry(row.confirmation_date, 'confirmed', null, null);
      previous = null;
      previousEmployment = row.employment_id;
    } else if (previous && previous.position_id !== row.position_id) {
      entry(row.from_date, 'position', previous.position_code, row.position_code);
    }
    const left = row.earlier_seat ? null : (row.exit_date ?? row.end_date);
    if (left && !exits.has(row.employment_id)) {
      exits.add(row.employment_id);
      entry(left, 'exited', row.title, null);
    }
    if (previous) {
      const date = row.from_date;
      const before = previous;
      if (before.title !== row.title) entry(date, 'title', before.title, row.title);
      if (before.department !== row.department)
        entry(date, 'department', before.department, row.department);
      if (before.grade !== row.grade) entry(date, 'grade', before.grade, row.grade);
      if ((before.entity ?? null) !== (row.entity ?? null))
        entry(date, 'entity', before.entity, row.entity);
      if ((before.location ?? null) !== (row.location ?? null))
        entry(date, 'location', before.location, row.location);
      const beforeManager =
        before.manager_name ?? (before.manager_title ? `(${before.manager_title})` : null);
      if (
        before.reports_to_position_id !== row.reports_to_position_id ||
        beforeManager !== manager
      ) {
        entry(date, 'manager', beforeManager, manager);
      }
    }
    previous = { ...row };
  }
  return entries;
}

/** Sort key: date, then a fixed order so joins come before changes on the same day. */
const ORDER: Record<string, number> = {
  joined: 0,
  confirmed: 1,
  title: 2,
  department: 3,
  grade: 4,
  entity: 5,
  location: 6,
  manager: 7,
  exited: 9,
};

/**
 * The career timeline of a person, oldest first. Needs the person to be visible (full record).
 * Registered sources are asked in registration order; a source that throws "access denied" or says
 * `canRead` is false contributes a labelled placeholder, any other failure is not swallowed.
 */
export async function careerTimeline(s: ScopedSession, personId: string): Promise<TimelineEntry[]> {
  const { access } = await requireVisiblePerson(s, personId);
  if (access.level !== 'full') throw new AccessDeniedError();
  const asOf = await today(s.tx, s.actor.orgId);
  const out: TimelineEntry[] = [];
  const push = (
    source: string,
    sourceLabel: string,
    list: Omit<TimelineEntry, 'id' | 'source' | 'sourceLabel' | 'placeholder'>[],
    placeholder = false,
  ) => {
    list.forEach((item, index) =>
      out.push({
        ...item,
        id: `${source}:${out.length + index}`,
        source,
        sourceLabel,
        placeholder,
      }),
    );
  };
  push('org', 'Organisation', await organisationEntries(s, personId));
  for (const source of sources.values()) {
    const allowed = source.canRead ? await source.canRead(s, personId) : true;
    if (!allowed) {
      push(
        source.key,
        source.label,
        [{ date: asOf, kind: 'restricted', from: null, to: null, detail: null }],
        true,
      );
      continue;
    }
    try {
      push(source.key, source.label, await source.load(s, personId));
    } catch (error) {
      if (error instanceof AccessDeniedError) {
        push(
          source.key,
          source.label,
          [{ date: asOf, kind: 'restricted', from: null, to: null, detail: null }],
          true,
        );
      } else throw error;
    }
  }
  return out
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        a.item.date.localeCompare(b.item.date) ||
        (ORDER[a.item.kind] ?? 5) - (ORDER[b.item.kind] ?? 5) ||
        a.index - b.index,
    )
    .map(({ item }, index) => ({ ...item, id: `${item.source}:${index}` }));
}
