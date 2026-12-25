import { addDays, addMonths, daysBetween, monthEnd } from './dates';

/*
 * Attrition and retention (RPT-04), as pure functions. The definitions, which the screens repeat:
 *
 *   service      one unbroken stretch of employment with the company. A transfer (the next
 *                employment starts no later than the day after the last one ended, and no exit case
 *                closed it) carries the same service on: it is neither a leaver nor a joiner, also
 *                when it changes legal entity. A rehire after an exit is a new service.
 *   headcount    services running on a day, the last day included. Someone serving notice is
 *                counted until their last day.
 *   average      the mean of the headcount on the day before the period, at every month end inside
 *                it and on its last day.
 *   leaver       a service whose last day falls inside the period. A period never runs past today,
 *                so notice still being served is not yet a leaving.
 *   attrition    leavers / average headcount, for the period as it is (not annualised). No average
 *                headcount: no rate (shown as a dash, never 0 %).
 *   resigned     the leaver resigned. Every other ending (dismissal, retrenchment, retirement, end
 *                of contract, death, disablement, or an end with no exit case or settlement) is "dismissed or
 *                ended".
 *                An exit whose case the viewer may not read counts as a leaver and as neither.
 *   visibility   each seat carries what the viewer may see of it. A day, a joining or a leaving is
 *                counted only where the seat it is about is visible, so a viewer limited to one
 *                company sees that company's own history: who sat there, also if they have moved on.
 *   retention    of the people who joined in a month, those still in service on the day that
 *                completes 3, 6 or 12 months. Shown only once everyone in the month has reached it.
 */

/** `unknown`: an exit closed it, but the viewer may not read which kind. */
export type ExitKind = 'resigned' | 'ended' | 'unknown';

/**
 * What the viewer may see of a seat: `full` the facts of the record (dates included), `basic` that
 * someone sat there, null nothing.
 */
export type Sight = 'full' | 'basic' | null;

/** Where someone sat over a stretch of their service. */
export interface SeatSpan {
  see: Sight;
  from: string;
  departmentId: string | null;
  gradeId: string | null;
  entityId: string | null;
  locationId: string | null;
  title: string | null;
  /** The employee code of the employment that held it: a later one may carry another. */
  code?: string | null;
}

/** One employment as recorded. */
export interface Stint {
  personId: string;
  employmentId: string;
  start: string;
  /** Last working day; null while it runs. */
  end: string | null;
  /** An exit closed it, so what follows is a rehire and not a transfer. */
  closedByExit: boolean;
  /** How it ended; ignored while it runs. */
  exit: ExitKind | null;
  seats: SeatSpan[];
}

/** One unbroken stretch of employment: what every measure counts. */
export interface Service {
  personId: string;
  /** The latest employment of the stretch. */
  employmentId: string;
  start: string;
  end: string | null;
  exit: ExitKind | null;
  seats: SeatSpan[];
}

export function services(stints: readonly Stint[]): Service[] {
  const sorted = [...stints].sort(
    (a, b) => a.personId.localeCompare(b.personId) || a.start.localeCompare(b.start),
  );
  const out: (Service & { closedByExit: boolean })[] = [];
  for (const stint of sorted) {
    const last = out.at(-1);
    const carriesOn =
      last !== undefined &&
      last.personId === stint.personId &&
      !last.closedByExit &&
      (last.end === null || stint.start <= addDays(last.end, 1));
    if (carriesOn) {
      const running = last.end === null || stint.end === null;
      last.end = running ? null : last.end! > stint.end! ? last.end : stint.end;
      last.employmentId = stint.employmentId;
      last.closedByExit = stint.closedByExit;
      last.exit = stint.exit;
      last.seats = [...last.seats, ...stint.seats];
    } else {
      out.push({
        personId: stint.personId,
        employmentId: stint.employmentId,
        start: stint.start,
        end: stint.end,
        exit: stint.exit,
        closedByExit: stint.closedByExit,
        seats: [...stint.seats],
      });
    }
  }
  return out.map(({ closedByExit: _closed, ...service }) => ({
    ...service,
    exit: service.end === null ? null : (service.exit ?? 'ended'),
    seats: [...service.seats].sort((a, b) => a.from.localeCompare(b.from)),
  }));
}

export const inService = (s: Service, on: string): boolean =>
  s.start <= on && (s.end === null || s.end >= on);

/** The seat held on a day; the first one for a day before any (a joining date earlier than the seat). */
export function seatOn(s: Service, on: string): SeatSpan | null {
  let found: SeatSpan | null = s.seats[0] ?? null;
  for (const seat of s.seats) if (seat.from <= on) found = seat;
  return found;
}

/** What the viewer may see of the seat held (or, on a joining day, about to be held) that day. */
export const seenOn = (s: Service, on: string): Sight => seatOn(s, on)?.see ?? null;

export const TENURE_BANDS = [
  { key: 'under_6m', label: 'Under 6 months', months: 0 },
  { key: '6m_1y', label: '6 months to 1 year', months: 6 },
  { key: '1y_2y', label: '1 to 2 years', months: 12 },
  { key: '2y_5y', label: '2 to 5 years', months: 24 },
  { key: '5y_more', label: '5 years or more', months: 60 },
] as const;

export function tenureBand(start: string, on: string): (typeof TENURE_BANDS)[number] {
  let band: (typeof TENURE_BANDS)[number] = TENURE_BANDS[0];
  for (const candidate of TENURE_BANDS)
    if (addMonths(start, candidate.months) <= on) band = candidate;
  return band;
}

export const BREAKDOWNS = ['department', 'grade', 'tenure', 'location', 'entity'] as const;
export type Breakdown = (typeof BREAKDOWNS)[number];

/** The group a service is counted in on a day ('' when the seat does not say). */
export function groupOf(s: Service, by: Breakdown, on: string): string {
  if (by === 'tenure') return tenureBand(s.start, on).key;
  const seat = seatOn(s, on);
  const id =
    by === 'department'
      ? seat?.departmentId
      : by === 'grade'
        ? seat?.gradeId
        : by === 'entity'
          ? seat?.entityId
          : seat?.locationId;
  return id ?? '';
}

export interface Period {
  from: string;
  to: string;
}

/** The days headcount is sampled on. */
export function samplePoints({ from, to }: Period): string[] {
  const points = [addDays(from, -1)];
  for (let end = monthEnd(from); end < to; end = monthEnd(addDays(end, 1))) points.push(end);
  points.push(to);
  return points;
}

/** Cut off at today; null when the period has not started. */
export function upTo(period: Period, today: string): Period | null {
  if (period.from > today) return null;
  return { from: period.from, to: period.to > today ? today : period.to };
}

/** The period of the same length just before, and the same dates a year earlier. */
export function comparisonPeriods({ from, to }: Period): { previous: Period; yearBefore: Period } {
  const wholeMonths = from.endsWith('-01') && to === monthEnd(to);
  const months =
    (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
    (Number(to.slice(5, 7)) - Number(from.slice(5, 7))) +
    1;
  const previous = wholeMonths
    ? { from: addMonths(from, -months), to: addDays(from, -1) }
    : { from: addDays(from, -(daysBetween(from, to) + 1)), to: addDays(from, -1) };
  const back = (date: string) =>
    date === monthEnd(date)
      ? monthEnd(addMonths(`${date.slice(0, 7)}-01`, -12))
      : addMonths(date, -12);
  return { previous, yearBefore: { from: addMonths(from, -12), to: back(to) } };
}

export interface AttritionGroup {
  key: string;
  opening: number;
  closing: number;
  average: number;
  resigned: number;
  ended: number;
  leavers: number;
  /** Percent with one decimal; null without an average headcount. */
  rate: number | null;
}

export const rateOf = (leavers: number, average: number): number | null =>
  average > 0 ? Math.round((leavers / average) * 1000) / 10 : null;

/** One row per group that had anyone in it or lost anyone, and the whole of what was given. */
export function attrition(
  all: readonly Service[],
  period: Period,
  by: Breakdown,
): { groups: AttritionGroup[]; total: AttritionGroup } {
  const points = samplePoints(period);
  const empty = (key: string) => ({
    key,
    opening: 0,
    closing: 0,
    sum: 0,
    resigned: 0,
    ended: 0,
    leavers: 0,
  });
  const groups = new Map<string, ReturnType<typeof empty>>();
  const total = empty('');
  const at = (key: string) => {
    let group = groups.get(key);
    if (!group) groups.set(key, (group = empty(key)));
    return group;
  };
  for (const service of all) {
    points.forEach((point, i) => {
      if (!inService(service, point) || !seenOn(service, point)) return;
      for (const g of [at(groupOf(service, by, point)), total]) {
        g.sum += 1;
        if (i === 0) g.opening += 1;
        if (i === points.length - 1) g.closing += 1;
      }
    });
    if (
      service.end !== null &&
      service.end >= period.from &&
      service.end <= period.to &&
      seenOn(service, service.end)
    ) {
      for (const g of [at(groupOf(service, by, service.end)), total]) {
        g.leavers += 1;
        if (service.exit === 'resigned') g.resigned += 1;
        else if (service.exit === 'ended') g.ended += 1;
      }
    }
  }
  const finish = ({ sum, ...g }: ReturnType<typeof empty>): AttritionGroup => {
    const average = sum / points.length;
    return { ...g, average: Math.round(average * 10) / 10, rate: rateOf(g.leavers, average) };
  };
  return { groups: [...groups.values()].map(finish), total: finish(total) };
}

export const RETENTION_MONTHS = [3, 6, 12] as const;

/**
 * A list its source caps at `limit`, read whole: a window of dates that comes back full is halved and
 * read again. Null when a single day alone fills the list, so the caller can say so.
 */
export async function pageByDates<T extends { id: string }>(
  read: (from: string, to: string) => Promise<T[]>,
  window: Period,
  limit: number,
): Promise<T[] | null> {
  const found = await read(window.from, window.to);
  if (found.length < limit) return found;
  if (window.from >= window.to) return null;
  const middle = addDays(window.from, Math.floor(daysBetween(window.from, window.to) / 2));
  const early = await pageByDates(read, { from: window.from, to: middle }, limit);
  if (!early) return null;
  const late = await pageByDates(read, { from: addDays(middle, 1), to: window.to }, limit);
  if (!late) return null;
  // A request that spans the middle is in both halves.
  return [...new Map([...early, ...late].map((row) => [row.id, row])).values()];
}

export interface Cohort {
  /** YYYY-MM of joining. */
  month: string;
  joined: number;
  /** Still in service at each mark, on a seat in view; null until the whole month has reached it. */
  retained: (number | null)[];
  /** Where they had got to is out of view at that mark: neither stayed nor left; null as above. */
  moved: (number | null)[];
}

export function retention(all: readonly Service[], today: string, months: Period): Cohort[] {
  const cohorts = new Map<string, Service[]>();
  for (const service of all) {
    if (service.start < months.from || service.start > months.to || service.start > today) continue;
    if (!seenOn(service, service.start)) continue;
    const key = service.start.slice(0, 7);
    cohorts.set(key, [...(cohorts.get(key) ?? []), service]);
  }
  return [...cohorts]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, members]) => {
      const marks = RETENTION_MONTHS.map((mark) => {
        const due = (s: Service) => addDays(addMonths(s.start, mark), -1);
        if (members.some((s) => due(s) > today)) return { kept: null, moved: null };
        let kept = 0;
        let moved = 0;
        for (const s of members) {
          // The day that says what became of them: the mark, or the day they left before it.
          const left = s.end !== null && s.end < due(s);
          if (!seenOn(s, left ? s.end! : due(s))) moved += 1;
          else if (!left) kept += 1;
        }
        return { kept, moved };
      });
      return {
        month,
        joined: members.length,
        retained: marks.map((m) => m.kept),
        moved: marks.map((m) => m.moved),
      };
    });
}
