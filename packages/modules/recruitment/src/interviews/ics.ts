/*
 * Calendar invites as standard iCalendar text (RFC 5545). One UID per interview for its whole
 * life; SEQUENCE goes up on every change so a calendar replaces the old entry (METHOD:REQUEST,
 * same UID, higher SEQUENCE) and removes it on cancel (METHOD:CANCEL). Times are written in UTC;
 * the description spells out the wall-clock time in the organisation's zone. Pure.
 */

import { describeInstant } from './time';

export interface InviteAttendee {
  name: string;
  /** Without an address the person is named in the description only. */
  email: string | null;
}

export interface InviteInput {
  uid: string;
  sequence: number;
  /** `cancelled` produces METHOD:CANCEL; every other status keeps the entry. */
  status: 'scheduled' | 'completed' | 'cancelled' | 'no_show';
  startsAt: Date;
  endsAt: Date;
  timeZone: string;
  title: string;
  /** Free lines under the schedule (round, mode); no personal data of other people. */
  details?: string[];
  location?: string | null;
  videoLink?: string | null;
  organizer: { name: string; email: string };
  attendees: InviteAttendee[];
  /** When the invite was produced (DTSTAMP). */
  now: Date;
}

const utcStamp = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');

/** Escapes text values (backslash, semicolon, comma, line breaks). */
export const escapeText = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Folds a content line at 75 octets (continuation lines start with one space). */
export function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const chunks: string[] = [];
  let current = '';
  let size = 0;
  let limit = 75;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (size + bytes > limit) {
      chunks.push(current);
      current = '';
      size = 0;
      limit = 74; // the leading space counts
    }
    current += ch;
    size += bytes;
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n ');
}

const param = (value: string) => value.replace(/["\r\n;:,]/g, ' ');

export function buildInvite(input: InviteInput): string {
  const cancelled = input.status === 'cancelled';
  const when = describeInstant(input.startsAt, input.timeZone);
  const description = [
    `${when.date}, ${when.time} ${when.zone}`,
    ...(input.details ?? []),
    ...(input.videoLink ? [`Join: ${input.videoLink}`] : []),
    ...(cancelled ? ['This interview has been cancelled.'] : []),
  ].join('\n');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SolarHR//Interviews//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${cancelled ? 'CANCEL' : 'REQUEST'}`,
    'BEGIN:VEVENT',
    `UID:${input.uid}`,
    `SEQUENCE:${input.sequence}`,
    `DTSTAMP:${utcStamp(input.now)}`,
    `DTSTART:${utcStamp(input.startsAt)}`,
    `DTEND:${utcStamp(input.endsAt)}`,
    `SUMMARY:${escapeText(cancelled ? `Cancelled: ${input.title}` : input.title)}`,
    `DESCRIPTION:${escapeText(description)}`,
    ...(input.location ? [`LOCATION:${escapeText(input.location)}`] : []),
    ...(input.videoLink ? [`URL:${input.videoLink}`] : []),
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    `ORGANIZER;CN="${param(input.organizer.name)}":mailto:${input.organizer.email}`,
    ...input.attendees
      .filter((a) => a.email)
      .map(
        (a) =>
          `ATTENDEE;CN="${param(a.name)}";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a.email}`,
      ),
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}
