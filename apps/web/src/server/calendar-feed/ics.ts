import { toHeaderText } from '@solarhr/core';
import { escapeText, foldLine } from '@solarhr/module-recruitment';

/*
 * The calendar subscription as iCalendar text (RFC 5545): the whole set each time, so an entry that
 * is gone here goes from the person's calendar too. Titles are plain and every control character is
 * dropped from them, so no title can start a new line or property.
 */

export type FeedEvent = {
  /** Stable for the same thing, so a calendar updates the entry instead of adding another. */
  uid: string;
  title: string;
} & (
  | { start: Date; end: Date }
  /** Whole days, `YYYY-MM-DD`, both included. */
  | { fromDate: string; toDate: string }
);

const stamp = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** The end of a whole-day entry is the day after its last day. */
function dayAfter(date: string): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

const day = (date: string) => date.replaceAll('-', '');

function eventLines(event: FeedEvent, now: Date): string[] {
  return [
    'BEGIN:VEVENT',
    `UID:${event.uid}`,
    `DTSTAMP:${stamp(now)}`,
    ...('start' in event
      ? [`DTSTART:${stamp(event.start)}`, `DTEND:${stamp(event.end)}`]
      : [
          `DTSTART;VALUE=DATE:${day(event.fromDate)}`,
          `DTEND;VALUE=DATE:${day(dayAfter(event.toDate))}`,
        ]),
    `SUMMARY:${escapeText(toHeaderText(event.title))}`,
    'END:VEVENT',
  ];
}

export function buildFeed(events: readonly FeedEvent[], now: Date): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SolarHR//My calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:SolarHR',
    ...events.flatMap((event) => eventLines(event, now)),
    'END:VCALENDAR',
  ];
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
