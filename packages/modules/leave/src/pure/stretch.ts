import { addDays } from './dates';
import type { CountedDay } from './daycount';
import { MILLI_PER_DAY, type Portion } from './types';

/*
 * Requests that run into each other. Two requests are joined when no working time lies between them:
 * they touch, or only weekly offs and holidays separate them. A half day worked at either end breaks
 * the join. A stretch is a request with every request joined to it, one after another.
 */

export interface Span {
  id: string;
  typeCode: string;
  fromDate: string;
  toDate: string;
  startPortion: Portion;
  endPortion: Portion;
  /** Days counted against the balance, in thousandths. */
  milliDays: number;
}

export type OffDay = (date: string) => boolean;

/** The first and last days of a span that are not days off; null when it is days off only. */
function workingEnds(span: Span, isOff: OffDay): { first: string; last: string } | null {
  let first = span.fromDate;
  while (first <= span.toDate && isOff(first)) first = addDays(first, 1);
  if (first > span.toDate) return null;
  let last = span.toDate;
  while (isOff(last)) last = addDays(last, -1);
  return { first, last };
}

/** The days strictly between two dates, or null when one of them is a working day. */
function offGap(after: string, before: string, isOff: OffDay): string[] | null {
  const gap: string[] = [];
  for (let d = addDays(after, 1); d < before; d = addDays(d, 1)) {
    if (!isOff(d)) return null;
    gap.push(d);
  }
  return gap;
}

/** The days off between two joined spans (`earlier` first), or null when they are not joined. */
export function joinGap(earlier: Span, later: Span, isOff: OffDay): string[] | null {
  const a = workingEnds(earlier, isOff);
  const b = workingEnds(later, isOff);
  if (!a || !b) return null;
  if (a.last === b.first) {
    return earlier.endPortion === 'first_half' && later.startPortion === 'second_half' ? [] : null;
  }
  if (a.last > b.first) return null;
  // Working the rest of the last day, or the start of the first, is a break.
  if (a.last === earlier.toDate && earlier.endPortion === 'first_half') return null;
  if (b.first === later.fromDate && later.startPortion === 'second_half') return null;
  return offGap(a.last, b.first, isOff);
}

export interface Stretch {
  /** The spans joined to the subject, not the subject itself. */
  others: Span[];
  from: string;
  to: string;
  /** The subject's counted days plus the joined ones'. */
  milliDays: number;
}

/** The stretch around `subject` among `candidates`; `accept` says which of them may be part of it. */
export function stretchOf(
  subject: Span,
  candidates: readonly Span[],
  isOff: OffDay,
  accept: (span: Span) => boolean,
): Stretch {
  const pool = candidates.filter((c) => c.id !== subject.id && accept(c));
  const members: Span[] = [subject];
  for (let found = true; found;) {
    found = false;
    for (let i = 0; i < pool.length; i += 1) {
      const next = pool[i]!;
      if (
        members.some((m) => joinGap(m, next, isOff) !== null || joinGap(next, m, isOff) !== null)
      ) {
        members.push(next);
        pool.splice(i, 1);
        found = true;
        break;
      }
    }
  }
  return {
    others: members.slice(1),
    from: members.reduce((d, m) => (m.fromDate < d ? m.fromDate : d), subject.fromDate),
    to: members.reduce((d, m) => (m.toDate > d ? m.toDate : d), subject.toDate),
    milliDays: members.reduce((sum, m) => sum + m.milliDays, 0),
  };
}

/** Whether `other` touches `subject` on either side. */
export function isJoined(subject: Span, other: Span, isOff: OffDay): boolean {
  return joinGap(subject, other, isOff) !== null || joinGap(other, subject, isOff) !== null;
}

/**
 * The sandwich rule: days off strictly inside a continuous stretch count as leave; those before its
 * first working day or after its last do not. `days` is the default count of the request; the result
 * counts its enclosed days off, and adds the days off that lie between it and a joined request of the
 * same type (`bridges`, computed by `sandwichBridges`).
 */
export function applySandwich(
  days: readonly CountedDay[],
  bridges: readonly { date: string; withId: string; label: string | null }[],
): CountedDay[] {
  const worked = days.filter((d) => d.skipped === null && d.milliDays > 0);
  if (worked.length === 0) return [...days];
  const first = worked[0]!.date;
  const last = worked[worked.length - 1]!.date;
  const bridged = new Map(bridges.map((b) => [b.date, b]));
  const counted = days.map((d): CountedDay => {
    const bridge = bridged.get(d.date);
    if (d.skipped !== null && (bridge || (d.date > first && d.date < last))) {
      return {
        ...d,
        portion: 'full',
        milliDays: MILLI_PER_DAY,
        skipped: null,
        sandwiched: d.skipped,
        ...(bridge ? { bridge: bridge.withId } : {}),
      };
    }
    return d;
  });
  const have = new Set(days.map((d) => d.date));
  for (const bridge of bridges) {
    if (have.has(bridge.date)) continue;
    counted.push({
      date: bridge.date,
      portion: 'full',
      milliDays: MILLI_PER_DAY,
      skipped: null,
      label: bridge.label,
      sandwiched: 'weekly_off',
      bridge: bridge.withId,
    });
  }
  return counted.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * The days off between a request and the requests of its type joined to it, which the request now
 * encloses. A day already counted by a neighbour is left out.
 */
export function sandwichBridges(
  subject: Span,
  sameType: readonly (Span & { countedDates: readonly string[] })[],
  isOff: OffDay,
): { date: string; withId: string }[] {
  const out = new Map<string, string>();
  const taken = new Set(sameType.flatMap((s) => s.countedDates));
  for (const other of sameType) {
    if (other.id === subject.id) continue;
    const gap = joinGap(subject, other, isOff) ?? joinGap(other, subject, isOff);
    if (gap === null) continue;
    for (const date of gap) if (!taken.has(date)) out.set(date, other.id);
  }
  return [...out]
    .map(([date, withId]) => ({ date, withId }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Whether a request still encloses a day off that a neighbour counted because of it: it waits, is
 * sent back or is approved, and has not been cut short before that day.
 */
export function bridgeStands(
  date: string,
  partner: { status: string; effectiveTo: string | null } | undefined,
): boolean {
  if (!partner || !['pending', 'sent_back', 'approved'].includes(partner.status)) return false;
  return partner.effectiveTo === null || date <= partner.effectiveTo;
}

/**
 * The days of an approved request that still count as leave: up to where it was cut short, and each
 * day off the sandwich rule added while the neighbour it was counted for still stands. Such a day can
 * lie before the request's first day or after its last. Every reader of leave taken asks here, so
 * that they agree.
 */
export function daysStillTaken<
  D extends { date: string; milliDays: number; bridge?: string | undefined },
>(
  request: { status: string; toDate: string; effectiveTo: string | null; breakdown: readonly D[] },
  partnerOf: (id: string) => { status: string; effectiveTo: string | null } | undefined,
): D[] {
  if (request.status === 'cancelled') return [];
  const end = request.effectiveTo ?? request.toDate;
  return request.breakdown.filter((d) => {
    if (d.milliDays <= 0) return false;
    if (!d.bridge) return d.date <= end;
    return (
      bridgeStands(d.date, partnerOf(d.bridge)) && (request.effectiveTo === null || d.date <= end)
    );
  });
}
