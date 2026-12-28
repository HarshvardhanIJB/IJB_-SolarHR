import { and, eq, inArray, or, sql, type SQL } from '@solarhr/db/orm';
import { people, personIdentifiers, personBankAccounts } from '@solarhr/db';
import {
  getSubjectResolver,
  grantsFor,
  maskSensitive,
  type Grant,
  type ScopedSession,
} from '@solarhr/core';
import { listDocuments } from '@solarhr/core/documents';
import { registerReport, type Row } from '@solarhr/module-reports/registry';
import {
  addDays,
  daysBetween,
  inService,
  seatOn,
  seenOn,
  services,
  type SeatSpan,
  type Service,
  type Sight,
  type Stint,
} from '@solarhr/module-reports/pure';
import { computeCompleteness, type CompletenessKey } from './completeness';
import { PERSON_OWNER } from './documents';
import { peoplePermissions as p } from './permissions';
import { personCondition } from './scope';

/*
 * The people module's reports (WP-60): headcount, record completeness and expiring documents, and
 * the service history the movement and attrition reports are worked out from. Everything is read
 * in a fixed number of queries however many people there are.
 *
 * A report never shows more than the screens show the same reader:
 *
 *   named        a person the directory lists for the viewer (either level). Their job facts are the
 *                directory's (the seat they hold now, or held on their last day), with the joining
 *                date, the last day and whether they have left, as the record shows at basic too.
 *   past seats   the career timeline is the full record's, so a date in the past, and a row about a
 *                seat someone has since left, need `people.profile.read` covering that seat (its own
 *                company and department, not where the person sits today).
 *   counts       a seat covered at either level is counted, on the days it was held.
 */

/** The most documents one read of the list takes. */
const DOCUMENT_LIMIT = 100_000;

/** What `employments.end_reason` says when an exit case closed the employment (offboarding's). */
export const EXIT_END_MARKER = 'Exit';

export interface PeopleHistory {
  stints: Stint[];
  /** The people the directory lists for the viewer. */
  listed: Set<string>;
  people: Map<string, { name: string }>;
  departments: Map<string, string>;
  grades: Map<string, string>;
  entities: Map<string, string>;
  locations: Map<string, string>;
}

const FULL = p['people.profile.read'];
/** Offboarding's right to read exit cases; named here because this module cannot import it. */
const EXITS = 'offboarding.case.read';
const BASIC = p['people.profile.basic.read'];

type SeatPlace = { entityId: string | null; departmentId: string | null };

type Covers = (personId: string, seat: SeatPlace) => boolean;

/**
 * Where one permission reaches, seat by seat: a grant for a company or department covers the seats
 * of that company or department; a team or own-record grant follows the person.
 */
export async function seatCoverage(s: ScopedSession, permission: string): Promise<Covers> {
  const grants = grantsFor(s.actor, permission);
  const subjects = { self: new Set<string>(), team: new Set<string>() };
  if (grants.some((g) => g.scopeType === 'self' || g.scopeType === 'team')) {
    const resolver = getSubjectResolver();
    // One after another: both read on the session's one connection.
    for (const id of await resolver.self({ db: s.tx, actor: s.actor })) {
      subjects.self.add(id);
      subjects.team.add(id);
    }
    if (grants.some((g) => g.scopeType === 'team'))
      for (const id of await resolver.team({ db: s.tx, actor: s.actor })) subjects.team.add(id);
  }
  const covers = (grant: Grant, personId: string, seat: SeatPlace) =>
    grant.scopeType === 'all' ||
    (grant.scopeType === 'entity' && grant.scopeRef !== null && seat.entityId === grant.scopeRef) ||
    (grant.scopeType === 'department' &&
      seat.departmentId !== null &&
      grant.departmentIds.includes(seat.departmentId)) ||
    ((grant.scopeType === 'self' || grant.scopeType === 'team') &&
      subjects[grant.scopeType].has(personId));
  return (personId, seat) => grants.some((g) => covers(g, personId, seat));
}

/** How much of a seat the viewer's grants open, for one person. */
async function sightOf(s: ScopedSession): Promise<(personId: string, seat: SeatPlace) => Sight> {
  const full = await seatCoverage(s, FULL);
  const basic = await seatCoverage(s, BASIC);
  return (personId, seat) =>
    full(personId, seat) ? 'full' : basic(personId, seat) ? 'basic' : null;
}

interface EmploymentRow extends Record<string, unknown> {
  person_id: string;
  full_name: string;
  id: string;
  position_id: string;
  start_date: string;
  end_date: string | null;
  end_reason: string | null;
  continued_by: string | null;
  employee_code: string | null;
  date_of_joining: string | null;
}

interface VersionRow extends Record<string, unknown> {
  position_id: string;
  from_date: string;
  to_date: string | null;
  title: string;
  department_id: string | null;
  grade_id: string | null;
  legal_entity_id: string | null;
  location_id: string | null;
}

const list = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/** The seats held over one segment of an employment, oldest first. */
function spans(
  versions: VersionRow[],
  from: string,
  to: string | null,
  see: (seat: SeatPlace) => Sight,
  code: string | null,
): SeatSpan[] {
  const overlapping = versions.filter(
    (v) => v.from_date <= (to ?? '9999-12-31') && (v.to_date ?? '9999-12-31') >= from,
  );
  const use = overlapping.length > 0 ? overlapping : versions.slice(0, 1);
  return use.map((v) => ({
    code,
    see: see({ entityId: v.legal_entity_id, departmentId: v.department_id }),
    from: v.from_date > from ? v.from_date : from,
    departmentId: v.department_id,
    gradeId: v.grade_id,
    entityId: v.legal_entity_id,
    locationId: v.location_id,
    title: v.title,
  }));
}

const cache = new WeakMap<ScopedSession, Promise<PeopleHistory>>();

/** The service history of everybody the viewer may see. Read once per session. */
export function peopleHistory(s: ScopedSession): Promise<PeopleHistory> {
  let pending = cache.get(s);
  if (!pending) cache.set(s, (pending = readHistory(s)));
  return pending;
}

async function readHistory(s: ScopedSession): Promise<PeopleHistory> {
  const orgId = s.actor.orgId;
  const sight = await sightOf(s);
  // Who the directory lists: the same condition it uses, on where each person sits now.
  const parts: SQL[] = [];
  for (const permission of [FULL, BASIC]) {
    if (grantsFor(s.actor, permission).length > 0) parts.push(await personCondition(s, permission));
  }
  const listed = new Set<string>();
  if (parts.length > 0) {
    const found = await s.tx.execute<{ id: string }>(
      sql`select people.id as id from people where ${or(...parts)!}`,
    );
    for (const row of found.rows) listed.add(row.id);
  }
  // Every employment of the organisation (row-level security confines it); what the viewer does not
  // see is dropped below.
  const none = parts.length === 0;
  const { rows } = await s.tx.execute<EmploymentRow>(sql`
    select people.id as person_id, people.full_name, e.id, e.position_id,
           e.start_date::text as start_date, e.end_date::text as end_date, e.end_reason,
           e.continued_by_employment_id as continued_by,
           ed.employee_code, ed.date_of_joining::text as date_of_joining
      from people
      join employments e on e.person_id = people.id and e.org_id = people.org_id
      left join employment_details ed on ed.employment_id = e.id
     where people.org_id = ${orgId}::uuid and ${none ? sql`false` : sql`true`}
     order by people.id, e.start_date`);
  const positionIds = [...new Set(rows.map((r) => r.position_id))];
  const versions = new Map<string, VersionRow[]>();
  if (positionIds.length > 0) {
    const found = await s.tx.execute<VersionRow>(sql`
      select position_id, effective_from::text as from_date, effective_to::text as to_date, title,
             department_id, grade_id, legal_entity_id, location_id
        from position_versions
       where org_id = ${orgId}::uuid and position_id in (${list(positionIds)})
       order by position_id, effective_from`);
    for (const v of found.rows) {
      const mine = versions.get(v.position_id);
      if (mine) mine.push(v);
      else versions.set(v.position_id, [v]);
    }
  }
  const names = await s.tx.execute<{ kind: string; id: string; label: string }>(sql`
    select 'd' as kind, id, name as label from departments where org_id = ${orgId}::uuid
    union all select 'g', id, code from grades where org_id = ${orgId}::uuid
    union all select 'e', id, code from legal_entities where org_id = ${orgId}::uuid
    union all select 'l', id, name from locations where org_id = ${orgId}::uuid`);
  const of = (kind: string) =>
    new Map(names.rows.filter((r) => r.kind === kind).map((r) => [r.id, r.label]));

  // A seat move leaves closed rows naming the live one: together they are one employment.
  const segments = new Map<string, EmploymentRow[]>();
  for (const row of rows) {
    const key = row.continued_by ?? row.id;
    const mine = segments.get(key);
    if (mine) mine.push(row);
    else segments.set(key, [row]);
  }
  const persons: PeopleHistory['people'] = new Map();
  const stints: Stint[] = [];
  const joinedOn = new Map<string, string>();
  for (const parts of segments.values()) {
    const live = parts.find((r) => r.continued_by === null);
    if (!live) continue;
    persons.set(live.person_id, { name: live.full_name });
    if (live.date_of_joining) {
      const known = joinedOn.get(live.person_id);
      if (!known || live.date_of_joining < known)
        joinedOn.set(live.person_id, live.date_of_joining);
    }
    const closedByExit = live.end_date !== null && live.end_reason === EXIT_END_MARKER;
    stints.push({
      personId: live.person_id,
      employmentId: live.id,
      start: parts.reduce((min, r) => (r.start_date < min ? r.start_date : min), live.start_date),
      end: live.end_date,
      closedByExit,
      // Which kind it was is offboarding's to say, under its own permission.
      exit: closedByExit ? 'unknown' : null,
      seats: parts.flatMap((r) =>
        spans(
          versions.get(r.position_id) ?? [],
          r.start_date,
          r.end_date,
          (seat) => sight(live.person_id, seat),
          live.employee_code,
        ),
      ),
    });
  }
  // Service starts on the date of joining on the record when that is earlier than the first seat.
  const first = new Map<string, Stint>();
  for (const stint of stints) {
    const known = first.get(stint.personId);
    if (!known || stint.start < known.start) first.set(stint.personId, stint);
  }
  for (const [personId, stint] of first) {
    const joined = joinedOn.get(personId);
    if (joined && joined < stint.start) stint.start = joined;
  }
  const known = new Set(
    stints
      .filter((st) => listed.has(st.personId) || st.seats.some((seat) => seat.see))
      .map((st) => st.personId),
  );
  return {
    listed,
    stints: stints.filter((st) => known.has(st.personId)),
    people: new Map([...persons].filter(([id]) => known.has(id))),
    departments: of('d'),
    grades: of('g'),
    entities: of('e'),
    locations: of('l'),
  };
}

/** Choices for a unit filter: only the units the viewer's own people sit in. */
export async function unitOptions(
  s: ScopedSession,
  unit: 'departments' | 'grades' | 'entities' | 'locations',
): Promise<{ value: string; label: string }[]> {
  const history = await peopleHistory(s);
  const key = (
    {
      departments: 'departmentId',
      grades: 'gradeId',
      entities: 'entityId',
      locations: 'locationId',
    } as const
  )[unit];
  // Choices come from the seats the viewer sees, so a filter offers nothing they cannot open.
  const used = new Set(
    history.stints.flatMap((st) => st.seats.filter((seat) => seat.see).map((seat) => seat[key])),
  );
  return [...history[unit]]
    .filter(([id]) => used.has(id))
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export const unitFilters = [
  {
    key: 'department',
    label: 'Department',
    type: 'select' as const,
    options: ({ s }: { s: ScopedSession }) => unitOptions(s, 'departments'),
  },
  {
    key: 'entity',
    label: 'Legal entity',
    type: 'select' as const,
    options: ({ s }: { s: ScopedSession }) => unitOptions(s, 'entities'),
  },
  {
    key: 'location',
    label: 'Location',
    type: 'select' as const,
    options: ({ s }: { s: ScopedSession }) => unitOptions(s, 'locations'),
  },
  {
    key: 'grade',
    label: 'Grade',
    type: 'select' as const,
    options: ({ s }: { s: ScopedSession }) => unitOptions(s, 'grades'),
  },
];

/** Whether a seat matches the unit filters. */
export function inUnits(seat: SeatSpan | null, filters: Readonly<Record<string, string>>): boolean {
  return (
    (!filters.department || seat?.departmentId === filters.department) &&
    (!filters.entity || seat?.entityId === filters.entity) &&
    (!filters.location || seat?.locationId === filters.location) &&
    (!filters.grade || seat?.gradeId === filters.grade)
  );
}

/**
 * The day whose seat a row about `on` shows, or null when the row is not this viewer's: the seat
 * held that day must be one they cover. A full-record reader of it gets that seat; anyone else the
 * directory's seat, and only for someone the directory lists (past seats are the full record's).
 */
export function namedAsOf(
  history: PeopleHistory,
  service: Service,
  on: string,
  today: string,
): string | null {
  const see = seenOn(service, on);
  if (!see) return null;
  if (see === 'full') return on;
  if (!history.listed.has(service.personId)) return null;
  if (service.start > today) return service.start;
  return service.end !== null && service.end < today ? service.end : today;
}

/** The person's details as of a day, for a row of a people list. */
export function personCells(history: PeopleHistory, service: Service, on: string): Row {
  const person = history.people.get(service.personId);
  const seat = seatOn(service, on);
  const name = (map: Map<string, string>, id: string | null | undefined) =>
    id ? (map.get(id) ?? null) : null;
  return {
    code: seat?.code ?? null,
    name: person?.name ?? '',
    title: seat?.title ?? null,
    department: name(history.departments, seat?.departmentId),
    grade: name(history.grades, seat?.gradeId),
    entity: name(history.entities, seat?.entityId),
    location: name(history.locations, seat?.locationId),
  };
}

export const personColumns = [
  { key: 'code', header: 'Employee code', type: 'text' as const },
  { key: 'name', header: 'Name', type: 'text' as const },
  { key: 'title', header: 'Job title', type: 'text' as const },
  { key: 'department', header: 'Department', type: 'text' as const },
  { key: 'grade', header: 'Grade', type: 'text' as const },
  { key: 'entity', header: 'Legal entity', type: 'text' as const },
  { key: 'location', header: 'Location', type: 'text' as const },
];

export const byName = (a: Row, b: Row) =>
  String(a.name ?? '').localeCompare(String(b.name ?? '')) ||
  String(a.code ?? '').localeCompare(String(b.code ?? ''));

const readPeople = [p['people.profile.read'], p['people.profile.basic.read']] as const;

registerReport({
  id: 'people.headcount',
  title: 'Headcount',
  note: 'Everyone in service on the date, the last day included. A transfer keeps one service. Another day than today needs the right to read the full record; "On notice" is told to those who may read exits.',
  group: 'people',
  anyOf: readPeople,
  wide: true,
  filters: [
    // Past seats are the career timeline's: the full record.
    { key: 'asOf', label: 'As on', type: 'date', anyOf: [FULL], initial: (today) => today },
    {
      key: 'status',
      label: 'Status',
      type: 'select',
      // No screen says who is on notice to anyone who may not read exits.
      anyOf: [EXITS],
      options: () => [
        { value: 'in_service', label: 'No last day set' },
        { value: 'on_notice', label: 'On notice' },
      ],
    },
    ...unitFilters,
  ],
  columns: [
    ...personColumns,
    { key: 'joined', header: 'Joined on', type: 'date' },
    { key: 'status', header: 'Status', type: 'text' },
    { key: 'lastDay', header: 'Last day', type: 'date' },
  ],
  rows: async ({ s, today, filters }) => {
    const history = await peopleHistory(s);
    const asOf = filters.asOf ?? today;
    // Exit access in one company says nothing about another's people.
    const readsExit = await seatCoverage(s, EXITS);
    const rows: Row[] = [];
    for (const svc of services(history.stints)) {
      if (!inService(svc, asOf)) continue;
      // Today's row names whom the directory lists; another day's, only a full-record reader's seats.
      const shown = namedAsOf(history, svc, asOf, today);
      if (shown === null || (asOf !== today && shown !== asOf)) continue;
      if (!inUnits(seatOn(svc, shown), filters)) continue;
      const listed = history.listed.has(svc.personId);
      const endSeen = svc.end !== null && (listed || seenOn(svc, svc.end) === 'full');
      const leaving = endSeen && svc.end! >= today;
      const lastSeat = leaving ? seatOn(svc, svc.end!) : null;
      const saysNotice = lastSeat !== null && readsExit(svc.personId, lastSeat);
      const status =
        endSeen && svc.end! < today ? 'Exited' : saysNotice ? 'On notice' : 'In service';
      if (filters.status === 'on_notice' && status !== 'On notice') continue;
      if (filters.status === 'in_service' && svc.end !== null) continue;
      rows.push({
        ...personCells(history, svc, shown),
        joined: listed || seenOn(svc, svc.start) === 'full' ? svc.start : null,
        status,
        lastDay: endSeen ? svc.end : null,
      });
    }
    return rows.sort(byName);
  },
});

const ITEM_WORDS: Record<CompletenessKey, string> = {
  employeeCode: 'employee code',
  dateOfJoining: 'date of joining',
  pan: 'PAN',
  bankAccount: 'bank account',
  aadhaar: 'Aadhaar',
  uan: 'UAN',
  personalDetails: 'date of birth or gender',
  phone: 'phone',
  currentAddress: 'current address',
  emergencyContact: 'emergency contact',
  pfNominee: 'PF nominee',
  expiredDocument: 'an expired document',
};

registerReport({
  id: 'people.records',
  title: 'Record completeness',
  note: 'What is missing on each record of the people in service today. Numbers are always masked. "Blocks payroll" means a PAN, bank account, employee code or date of joining is missing.',
  group: 'compliance',
  anyOf: [p['people.profile.read']],
  wide: true,
  filters: [
    {
      key: 'show',
      label: 'Show',
      type: 'select',
      options: () => [
        { value: 'incomplete', label: 'With something missing' },
        { value: 'blocking', label: 'Blocking payroll' },
      ],
    },
  ],
  columns: [
    { key: 'code', header: 'Employee code', type: 'text' },
    { key: 'name', header: 'Name', type: 'text' },
    { key: 'department', header: 'Department', type: 'text' },
    { key: 'missing', header: 'Missing', type: 'text' },
    { key: 'blocks', header: 'Blocks payroll', type: 'text' },
    { key: 'pan', header: 'PAN', type: 'masked', anyOf: [p['people.identifier.read']] },
    { key: 'aadhaar', header: 'Aadhaar', type: 'masked', anyOf: [p['people.identifier.read']] },
    { key: 'uan', header: 'UAN', type: 'masked', anyOf: [p['people.identifier.read']] },
    { key: 'esic', header: 'ESIC', type: 'masked', anyOf: [p['people.identifier.read']] },
    { key: 'bank', header: 'Bank account', type: 'masked', anyOf: [p['people.bank.read']] },
  ],
  rows: async ({ s, today, filters }) => {
    const history = await peopleHistory(s);
    // Completeness is a full-record matter: only people the viewer reads at that level.
    const full = await s.tx.execute<{ id: string }>(
      sql`select people.id as id from people where ${await personCondition(s, p['people.profile.read'])}`,
    );
    const fullIds = new Set(full.rows.map((r) => r.id));
    const current = services(history.stints).filter(
      (svc) => fullIds.has(svc.personId) && inService(svc, today),
    );
    const ids = current.map((svc) => svc.personId);
    const completeness = await computeCompleteness(s, ids);
    const numbers = await maskedNumbers(s, ids);
    return current
      .map((svc) => {
        const state = completeness.get(svc.personId);
        const cells = personCells(history, svc, today);
        return {
          code: cells.code ?? null,
          name: cells.name ?? '',
          department: cells.department ?? null,
          missing: (state?.missing ?? []).map((key) => ITEM_WORDS[key]).join(', ') || null,
          blocks: (state?.blocking.length ?? 0) > 0 ? 'Yes' : 'No',
          ...numbers.get(svc.personId),
        };
      })
      .filter(
        (row) =>
          !filters.show ||
          (filters.show === 'blocking' ? row.blocks === 'Yes' : row.missing !== null),
      )
      .sort(byName);
  },
});

/**
 * The active identifiers and bank account of each person, masked, for those the viewer may read
 * them of. Only the last four characters are ever selected.
 */
export async function maskedNumbers(
  s: ScopedSession,
  personIds: string[],
): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  if (personIds.length === 0) return out;
  const put = (personId: string, key: string, value: string) => {
    const row = out.get(personId) ?? {};
    row[key] = value;
    out.set(personId, row);
  };
  if (grantsFor(s.actor, p['people.identifier.read']).length > 0) {
    const found = await s.tx
      .select({
        personId: personIdentifiers.personId,
        kind: personIdentifiers.kind,
        last4: personIdentifiers.valueLast4,
      })
      .from(personIdentifiers)
      .innerJoin(people, eq(people.id, personIdentifiers.personId))
      .where(
        and(
          await personCondition(s, p['people.identifier.read']),
          eq(personIdentifiers.status, 'active'),
          inArray(personIdentifiers.personId, personIds),
        ),
      );
    for (const row of found) put(row.personId, row.kind, maskSensitive(row.kind, row.last4));
  }
  if (grantsFor(s.actor, p['people.bank.read']).length > 0) {
    const found = await s.tx
      .select({ personId: personBankAccounts.personId, last4: personBankAccounts.accountLast4 })
      .from(personBankAccounts)
      .innerJoin(people, eq(people.id, personBankAccounts.personId))
      .where(
        and(
          await personCondition(s, p['people.bank.read']),
          eq(personBankAccounts.status, 'active'),
          inArray(personBankAccounts.personId, personIds),
        ),
      );
    for (const row of found) put(row.personId, 'bank', maskSensitive('bank_account', row.last4));
  }
  return out;
}

registerReport({
  id: 'people.documents_expiring',
  title: 'Documents expiring',
  note: 'Documents on a person’s record whose expiry date is within the days chosen, the expired ones included: for the people whose full record you may read.',
  group: 'compliance',
  anyOf: [p['people.profile.read']],
  allOf: ['documents.document.read'],
  wide: true,
  filters: [
    {
      key: 'within',
      label: 'Expiring within',
      type: 'select',
      initial: () => '60',
      options: () => [
        { value: 'expired', label: 'Already expired' },
        { value: '30', label: '30 days' },
        { value: '60', label: '60 days' },
        { value: '90', label: '90 days' },
        { value: '365', label: 'A year' },
      ],
    },
  ],
  columns: [
    { key: 'document', header: 'Document', type: 'text' },
    { key: 'kind', header: 'Type', type: 'text' },
    { key: 'name', header: 'Person', type: 'text' },
    { key: 'expiresOn', header: 'Expires on', type: 'date' },
    { key: 'daysLeft', header: 'Days left', type: 'integer' },
  ],
  rows: async ({ s, today, filters }) => {
    const until =
      filters.within === 'expired' ? addDays(today, -1) : addDays(today, Number(filters.within));
    // A document right alone reaches wider than the record does (a whole department, say), so the
    // list is held to the people whose full record the viewer reads, as that record's screen is.
    const full = await s.tx.execute<{ id: string }>(
      sql`select people.id as id from people where ${await personCondition(s, p['people.profile.read'])}`,
    );
    const fullIds = new Set(full.rows.map((r) => r.id));
    const found = await listDocuments(s, {
      ownerEntityType: PERSON_OWNER,
      limit: DOCUMENT_LIMIT,
    });
    const due = found.filter(
      (d) =>
        d.document.expiresOn &&
        d.document.expiresOn <= until &&
        fullIds.has(d.document.ownerEntityId),
    );
    const history = await peopleHistory(s);
    const rows = due
      .map(({ document, typeName }) => ({
        document: document.title,
        kind: typeName,
        name: history.people.get(document.ownerEntityId)?.name ?? null,
        expiresOn: document.expiresOn!,
        daysLeft: daysBetween(today, document.expiresOn!),
      }))
      .sort(
        (a, b) => a.expiresOn.localeCompare(b.expiresOn) || a.document.localeCompare(b.document),
      );
    return {
      rows,
      notice:
        found.length >= DOCUMENT_LIMIT
          ? 'Only the newest 100,000 documents were looked at; some may be missing.'
          : null,
    };
  },
});
