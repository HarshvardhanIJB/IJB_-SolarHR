import { and, eq, gte, ne } from '@solarhr/db/orm';
import { learningNominations, learningSessions, learningTrainings } from '@solarhr/db';
import type { ScopedSession } from '../access/scope';
import { AccessDeniedError } from '../errors';

/*
 * What goes in one person's calendar: their own approved leave, the company holidays of their
 * place, the interviews they are on the panel of and the training sessions they are booked on, each
 * with a plain title. Nothing else: no pay, no leave reason or type, no candidate, no other person.
 * The calendar address (apps/web) and the Microsoft 365 writer (the worker) both take it from here.
 *
 * Read as the person themself, so the lists are what their own screens would give them.
 */

export type CalendarItemKind = 'leave' | 'holiday' | 'interview' | 'training';

export type CalendarItem = { kind: CalendarItemKind; sourceId: string; title: string } & (
  { fromDate: string; toDate: string } | { start: Date; end: Date }
);

/**
 * The module lists the calendar reads, handed in by the app that has them (core depends on no
 * module): `listLeaveRequests` and `holidaysOfPerson` of the leave module, `listMyInterviews` of
 * recruitment.
 */
export interface CalendarSources {
  listLeaveRequests(
    s: ScopedSession,
    filter: { personId: string; status: 'approved'[]; from: string },
  ): Promise<
    {
      id: string;
      fromDate: string;
      toDate: string;
      effectiveTo: string | null;
      startPortion: string;
    }[]
  >;
  holidaysOfPerson(
    s: ScopedSession,
    input: { personId: string; year: number },
  ): Promise<{ id: string; date: string; label: string; kind: string }[]>;
  listMyInterviews(
    s: ScopedSession,
    options: { when: 'upcoming' | 'past' },
  ): Promise<{
    items: {
      id: string;
      status: string;
      localDate: string;
      openingTitle: string;
      startsAt: Date | string;
      endsAt: Date | string;
    }[];
  }>;
}

export interface CalendarItems {
  items: CalendarItem[];
  /** Parts the person's roles do not reach: nothing is known of them, so nothing is taken out. */
  leftOut: CalendarItemKind[];
}

/**
 * The person's entries that are not over before `since`. A login whose roles do not reach a part
 * has nothing there, and it is named in `leftOut`. Every other error fails the whole call: a part
 * silently missing would delete entries from the person's calendar.
 */
export async function calendarItemsOf(
  s: ScopedSession,
  input: {
    personId: string | null;
    /** The organisation's date today. */
    today: string;
    /** The earliest day still wanted. */
    since: string;
    holidays: boolean;
    sources: CalendarSources;
  },
): Promise<CalendarItems> {
  const { personId, today, since, sources } = input;
  const interviews = async (): Promise<CalendarItem[]> => {
    const upcoming = await sources.listMyInterviews(s, { when: 'upcoming' });
    const past = await sources.listMyInterviews(s, { when: 'past' });
    return [...upcoming.items, ...past.items]
      .filter((i) => i.status !== 'cancelled' && i.localDate >= since)
      .map((i) => ({
        kind: 'interview',
        sourceId: i.id,
        title: `Interview: ${i.openingTitle}`,
        start: new Date(i.startsAt),
        end: new Date(i.endsAt),
      }));
  };
  const leave = (personId: string) => async (): Promise<CalendarItem[]> =>
    (await sources.listLeaveRequests(s, { personId, status: ['approved'], from: since })).map(
      (r) => ({
        kind: 'leave',
        sourceId: r.id,
        title: r.fromDate === r.toDate && r.startPortion !== 'full' ? 'Leave (half day)' : 'Leave',
        fromDate: r.fromDate,
        toDate: r.effectiveTo ?? r.toDate,
      }),
    );
  const holidays = (personId: string) => async (): Promise<CalendarItem[]> => {
    // Early in January the days kept from the past are still last year's.
    const year = Number(today.slice(0, 4));
    const years = new Set([Number(since.slice(0, 4)), year, year + 1]);
    const found: CalendarItem[] = [];
    for (const each of years) {
      for (const h of await sources.holidaysOfPerson(s, { personId, year: each })) {
        if (h.date < since) continue;
        found.push({
          kind: 'holiday',
          sourceId: h.id,
          title: `${h.kind === 'optional' ? 'Optional holiday' : 'Holiday'}: ${h.label}`,
          fromDate: h.date,
          toDate: h.date,
        });
      }
    }
    return found;
  };
  // The person's own bookings only, by construction.
  const training = (personId: string) => async (): Promise<CalendarItem[]> => {
    const rows = await s.tx
      .select({
        id: learningSessions.id,
        name: learningTrainings.name,
        start: learningSessions.startsAt,
        end: learningSessions.endsAt,
      })
      .from(learningNominations)
      .innerJoin(learningSessions, eq(learningSessions.id, learningNominations.sessionId))
      .innerJoin(learningTrainings, eq(learningTrainings.id, learningSessions.trainingId))
      .where(
        and(
          eq(learningNominations.orgId, s.actor.orgId),
          eq(learningNominations.personId, personId),
          eq(learningNominations.status, 'nominated'),
          ne(learningSessions.status, 'cancelled'),
          gte(learningSessions.startsAt, new Date(`${since}T00:00:00Z`)),
        ),
      );
    return rows.map((r) => ({
      kind: 'training',
      sourceId: r.id,
      title: `Training: ${r.name}`,
      start: r.start,
      end: r.end,
    }));
  };

  // Started one after another, never together: they share one database transaction.
  const parts: [CalendarItemKind, () => Promise<CalendarItem[]>][] = [['interview', interviews]];
  if (personId) {
    parts.push(['leave', leave(personId)]);
    if (input.holidays) parts.push(['holiday', holidays(personId)]);
    parts.push(['training', training(personId)]);
  }
  const all: CalendarItems = { items: [], leftOut: [] };
  for (const [kind, work] of parts) {
    try {
      all.items.push(...(await work()));
    } catch (error) {
      if (!(error instanceof AccessDeniedError)) throw error;
      // The login's id and the part's name only.
      console.warn(`[calendar] left out, not allowed: part=${kind} user=${s.actor.userId}`);
      all.leftOut.push(kind);
    }
  }
  return all;
}
