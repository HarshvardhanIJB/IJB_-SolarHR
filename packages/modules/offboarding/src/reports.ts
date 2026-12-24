import { and, eq, inArray, ne } from '@solarhr/db/orm';
import { exitCases, settlements } from '@solarhr/db';
import { hasPermission, ValidationError, type ScopedSession } from '@solarhr/core';
import { registerReport, type Column, type Row } from '@solarhr/module-reports/registry';
import {
  attrition,
  BREAKDOWNS,
  comparisonPeriods,
  monthEnd,
  retention,
  rateOf,
  RETENTION_MONTHS,
  addMonths,
  seatOn,
  services,
  TENURE_BANDS,
  upTo,
  type AttritionGroup,
  type Breakdown,
  type ExitKind,
  type Period,
  type Service,
  type Stint,
} from '@solarhr/module-reports/pure';
import {
  byName,
  inUnits,
  namedAsOf,
  peopleHistory,
  personCells,
  personColumns,
  seatCoverage,
  unitFilters,
  type PeopleHistory,
} from '@solarhr/module-people/reports';
import { casesResource } from './context';
import { offboardingPermissions as p } from './permissions';

/*
 * Joiners and leavers, attrition and retention (WP-60, RPT-04). People's service history under the
 * viewer's scope, with how each exit closed it from the exit cases the viewer may read, or from the
 * final settlement where there is no case. The
 * definitions are in the reports module's pure functions and repeated in each report's note.
 */

const readPeople = ['people.profile.read', 'people.profile.basic.read'] as const;
/** The longest period worked out at once. */
const MAX_YEARS = 10;

const kindOf = (reason: string): ExitKind => (reason === 'resignation' ? 'resigned' : 'ended');

const cache = new WeakMap<ScopedSession, Promise<{ history: PeopleHistory; all: Service[] }>>();

function readServices(s: ScopedSession) {
  let pending = cache.get(s);
  if (!pending) cache.set(s, (pending = load(s)));
  return pending;
}

async function load(s: ScopedSession): Promise<{ history: PeopleHistory; all: Service[] }> {
  const history = await peopleHistory(s);
  const ended = history.stints.filter((st) => st.end !== null).map((st) => st.employmentId);
  const mayRead = hasPermission(s.actor, p['offboarding.case.read']);
  // How someone left is told seat by seat: exit access in one company says nothing of another's.
  const covers = await seatCoverage(s, p['offboarding.case.read']);
  const kinds = new Map<string, ExitKind>();
  const settled = new Map<string, ExitKind>();
  if (ended.length > 0) {
    // A final settlement is an exit too (one can be opened without a case), and names its reason.
    const rows = await s.tx
      .select({ employmentId: settlements.employmentId, reason: settlements.reason })
      .from(settlements)
      .where(
        and(
          eq(settlements.orgId, s.actor.orgId),
          ne(settlements.status, 'cancelled'),
          inArray(settlements.employmentId, ended),
        ),
      );
    for (const row of rows) settled.set(row.employmentId, kindOf(row.reason));
    if (mayRead) {
      const cases = await s.list(casesResource, {
        where: inArray(exitCases.stage, ['approved', 'left']),
      });
      for (const found of cases) kinds.set(found.employmentId, kindOf(found.reason));
    }
  }
  const stints: Stint[] = history.stints.map((st) => {
    if (st.end === null) return st;
    const fromCase = kinds.get(st.employmentId);
    const fromSettlement = settled.get(st.employmentId);
    const lastSeat = [...st.seats].reverse().find((seat) => seat.from <= st.end!) ?? st.seats[0];
    const told = lastSeat !== undefined && covers(st.personId, lastSeat);
    return {
      ...st,
      closedByExit: st.closedByExit || fromCase !== undefined || fromSettlement !== undefined,
      exit: told ? (fromCase ?? fromSettlement ?? st.exit ?? 'ended') : 'unknown',
    };
  });
  return { history, all: services(stints) };
}

function periodOf(from: string, to: string): Period {
  if (from > to || addMonths(from, MAX_YEARS * 12) <= to)
    throw new ValidationError('errors.reports.period');
  return { from, to };
}

const HOW: Record<ExitKind, string | null> = {
  resigned: 'Resigned',
  ended: 'Dismissed or ended',
  unknown: null,
};

registerReport({
  id: 'attrition.movement',
  title: 'Joiners and leavers',
  note: 'Who started or ended a service between the two dates, among the people your directory lists and the seats whose full record you may read. A transfer is neither. A last day still to come counts as a leaving when the dates reach it.',
  group: 'attrition',
  anyOf: readPeople,
  wide: true,
  filters: [
    { key: 'from', label: 'From', type: 'date', initial: (today) => `${today.slice(0, 7)}-01` },
    { key: 'to', label: 'To', type: 'date', initial: (today) => today },
    {
      key: 'event',
      label: 'Show',
      type: 'select',
      options: () => [
        { value: 'joined', label: 'Joiners' },
        { value: 'left', label: 'Leavers' },
      ],
    },
    ...unitFilters,
  ],
  columns: [
    { key: 'event', header: 'Event', type: 'text' },
    { key: 'date', header: 'Date', type: 'date' },
    ...personColumns,
    { key: 'how', header: 'How they left', type: 'text', anyOf: [p['offboarding.case.read']] },
  ],
  rows: async ({ s, today, filters }) => {
    const { from, to } = periodOf(filters.from!, filters.to!);
    const { history, all } = await readServices(s);
    const rows: Row[] = [];
    const add = (event: 'Joined' | 'Left', service: Service, date: string) => {
      if (filters.event && filters.event !== (event === 'Joined' ? 'joined' : 'left')) return;
      if (date < from || date > to) return;
      const shown = namedAsOf(history, service, date, today);
      if (shown === null || !inUnits(seatOn(service, shown), filters)) return;
      rows.push({
        event,
        date,
        ...personCells(history, service, shown),
        how: event === 'Left' && service.exit ? HOW[service.exit] : null,
      });
    };
    for (const service of all) {
      add('Joined', service, service.start);
      if (service.end !== null) add('Left', service, service.end);
    }
    return rows.sort((a, b) => String(a.date).localeCompare(String(b.date)) || byName(a, b));
  },
});

const BREAKDOWN_WORDS: Record<Breakdown, string> = {
  department: 'Department',
  grade: 'Grade',
  tenure: 'Time in service',
  location: 'Location',
  entity: 'Legal entity',
};

function labelOf(history: PeopleHistory, by: Breakdown, key: string): string {
  if (by === 'tenure') return TENURE_BANDS.find((b) => b.key === key)?.label ?? key;
  const map =
    by === 'department'
      ? history.departments
      : by === 'grade'
        ? history.grades
        : by === 'entity'
          ? history.entities
          : history.locations;
  return map.get(key) ?? 'Not set';
}

const attritionColumns: Column[] = [
  { key: 'group', header: 'Group', type: 'text' },
  { key: 'opening', header: 'At start', type: 'integer' },
  { key: 'closing', header: 'At end', type: 'integer' },
  { key: 'average', header: 'Average headcount', type: 'decimal' },
  { key: 'leavers', header: 'Leavers', type: 'integer' },
  { key: 'resigned', header: 'Resigned', type: 'integer', anyOf: [p['offboarding.case.read']] },
  {
    key: 'ended',
    header: 'Dismissed or ended',
    type: 'integer',
    anyOf: [p['offboarding.case.read']],
  },
  { key: 'rate', header: 'Attrition', type: 'percent' },
  { key: 'previousLeavers', header: 'Leavers, period before', type: 'integer' },
  { key: 'previousRate', header: 'Attrition, period before', type: 'percent' },
  { key: 'yearLeavers', header: 'Leavers, a year before', type: 'integer' },
  { key: 'yearRate', header: 'Attrition, a year before', type: 'percent' },
];

registerReport({
  id: 'attrition.rates',
  title: 'Attrition',
  note: 'Attrition is leavers divided by average headcount (the day before the period, every month end inside it and its last day), for the period as it is, not annualised. A transfer is not a leaving; a rehire starts a new service; someone on notice counts until their last day. A dash means there was nobody to measure.',
  group: 'attrition',
  anyOf: readPeople,
  wide: true,
  filters: [
    {
      key: 'from',
      label: 'From',
      type: 'date',
      initial: (today) => addMonths(`${today.slice(0, 7)}-01`, -11),
    },
    { key: 'to', label: 'To', type: 'date', initial: (today) => today },
    {
      key: 'by',
      label: 'Broken down by',
      type: 'select',
      initial: () => 'department',
      options: () => BREAKDOWNS.map((value) => ({ value, label: BREAKDOWN_WORDS[value] })),
    },
  ],
  columns: attritionColumns,
  rows: async ({ s, today, filters }) => {
    const asked = periodOf(filters.from!, filters.to!);
    const by = filters.by as Breakdown;
    const period = upTo(asked, today);
    if (!period) return [];
    const { history, all } = await readServices(s);
    const earlier = comparisonPeriods(period);
    const now = attrition(all, period, by);
    const before = attrition(all, earlier.previous, by);
    const year = attrition(all, earlier.yearBefore, by);
    const row = (
      group: string,
      mine: AttritionGroup,
      previous: AttritionGroup | undefined,
      yearBefore: AttritionGroup | undefined,
    ): Row => ({
      group,
      opening: mine.opening,
      closing: mine.closing,
      average: mine.average,
      leavers: mine.leavers,
      resigned: mine.resigned,
      ended: mine.ended,
      rate: mine.rate,
      previousLeavers: previous?.leavers ?? 0,
      previousRate: previous?.rate ?? null,
      yearLeavers: yearBefore?.leavers ?? 0,
      yearRate: yearBefore?.rate ?? null,
    });
    const keys = new Set([...now.groups, ...before.groups, ...year.groups].map((g) => g.key));
    const nobody = (key: string): AttritionGroup => ({
      key,
      opening: 0,
      closing: 0,
      average: 0,
      resigned: 0,
      ended: 0,
      leavers: 0,
      rate: null,
    });
    const rows = [...keys]
      .map((key) =>
        row(
          labelOf(history, by, key),
          now.groups.find((x) => x.key === key) ?? nobody(key),
          before.groups.find((x) => x.key === key),
          year.groups.find((x) => x.key === key),
        ),
      )
      .sort((a, b) =>
        by === 'tenure'
          ? TENURE_BANDS.findIndex((t) => t.label === a.group) -
            TENURE_BANDS.findIndex((t) => t.label === b.group)
          : String(a.group).localeCompare(String(b.group)),
      );
    return [...rows, row('All', now.total, before.total, year.total)];
  },
});

const MONTH_NAMES = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

registerReport({
  id: 'attrition.retention',
  title: 'Retention by joining month',
  note: 'Of the people who joined in each month, those still in service on the day that completes 3, 6 and 12 months. Someone who has moved somewhere you cannot see is counted as neither stayed nor left, and the rate is of those still in view. A dash means not everyone who joined that month has reached it yet. A rehire counts as joining again.',
  group: 'attrition',
  anyOf: readPeople,
  wide: true,
  filters: [
    {
      key: 'from',
      label: 'Joined from',
      type: 'month',
      initial: (today) => addMonths(`${today.slice(0, 7)}-01`, -23).slice(0, 7),
    },
    { key: 'to', label: 'Joined up to', type: 'month', initial: (today) => today.slice(0, 7) },
  ],
  columns: [
    { key: 'month', header: 'Joined in', type: 'text' },
    { key: 'joined', header: 'Joined', type: 'integer' },
    ...RETENTION_MONTHS.flatMap((mark): Column[] => [
      { key: `at${mark}`, header: `Still here at ${mark} months`, type: 'integer' },
      { key: `moved${mark}`, header: `Moved out of view by ${mark} months`, type: 'integer' },
      { key: `rate${mark}`, header: `Retention at ${mark} months`, type: 'percent' },
    ]),
  ],
  rows: async ({ s, today, filters }) => {
    const period = periodOf(`${filters.from}-01`, monthEnd(`${filters.to}-01`));
    const { all } = await readServices(s);
    return retention(all, today, period).map((cohort): Row => {
      const [year, month] = cohort.month.split('-');
      return {
        month: `${MONTH_NAMES[Number(month) - 1]} ${year}`,
        joined: cohort.joined,
        ...Object.fromEntries(
          RETENTION_MONTHS.flatMap((mark, i): [string, number | null][] => {
            const kept = cohort.retained[i] ?? null;
            const moved = kept === null ? null : cohort.moved[i]!;
            const inView = cohort.joined - (moved ?? 0);
            return [
              [`at${mark}`, kept],
              [`moved${mark}`, moved],
              [`rate${mark}`, kept === null || inView === 0 ? null : rateOf(kept, inView)],
            ];
          }),
        ),
      };
    });
  },
});
