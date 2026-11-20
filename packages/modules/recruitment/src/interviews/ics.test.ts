import { describe, expect, it } from 'vitest';
import { buildInvite, escapeText, foldLine, type InviteInput } from './ics';
import { zonedToUtc } from './time';

const base = (over: Partial<InviteInput> = {}): InviteInput => ({
  uid: 'interview-0b6c7d2e@solarhr.invalid',
  sequence: 0,
  status: 'scheduled',
  startsAt: zonedToUtc('2026-11-20', '10:00', 'Asia/Kolkata')!,
  endsAt: zonedToUtc('2026-11-20', '10:45', 'Asia/Kolkata')!,
  timeZone: 'Asia/Kolkata',
  title: 'Interview: Quality Engineer (Round 1)',
  details: ['Round: Technical interview'],
  location: 'Head office, Room 2',
  videoLink: null,
  organizer: { name: 'Hana Demo-Pipeline', email: 'hr@demo.solarhr.test' },
  attendees: [
    { name: 'Lakshmi Demo-Menon', email: 'interviewer@demo.solarhr.test' },
    { name: 'No Address', email: null },
  ],
  now: new Date('2026-11-18T09:00:00Z'),
  ...over,
});

const unfold = (text: string) => text.replace(/\r\n /g, '');

describe('buildInvite', () => {
  it('produces a request with one stable UID and the instant in UTC', () => {
    const ics = unfold(buildInvite(base()));
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('METHOD:REQUEST');
    expect(ics).toContain('UID:interview-0b6c7d2e@solarhr.invalid');
    expect(ics).toContain('SEQUENCE:0');
    // 10:00 India time is 04:30 UTC.
    expect(ics).toContain('DTSTART:20261120T043000Z');
    expect(ics).toContain('DTEND:20261120T051500Z');
    expect(ics).toContain('STATUS:CONFIRMED');
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });

  it('states the wall-clock time in the organisation zone in the description', () => {
    const ics = unfold(buildInvite(base()));
    expect(ics).toMatch(/DESCRIPTION:.*10:00 am/);
    expect(ics).toMatch(/IST|GMT\+5:30/);
  });

  it('keeps the UID and raises the sequence on an update', () => {
    const first = unfold(buildInvite(base()));
    const moved = unfold(
      buildInvite(
        base({
          sequence: 1,
          startsAt: zonedToUtc('2026-11-21', '15:00', 'Asia/Kolkata')!,
          endsAt: zonedToUtc('2026-11-21', '15:45', 'Asia/Kolkata')!,
        }),
      ),
    );
    expect(moved).toContain('METHOD:REQUEST');
    expect(moved).toContain('UID:interview-0b6c7d2e@solarhr.invalid');
    expect(moved).toContain('SEQUENCE:1');
    expect(moved).toContain('DTSTART:20261121T093000Z');
    expect(moved).not.toEqual(first);
  });

  it('cancels with METHOD:CANCEL, the same UID and a higher sequence', () => {
    const ics = unfold(buildInvite(base({ sequence: 2, status: 'cancelled' })));
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('STATUS:CANCELLED');
    expect(ics).toContain('UID:interview-0b6c7d2e@solarhr.invalid');
    expect(ics).toContain('SEQUENCE:2');
    expect(ics).toContain(
      'SUMMARY:Cancelled: Interview: Quality Engineer (Round 1)'.replace(/,/g, '\\,'),
    );
  });

  it('lists attendees that have an address only', () => {
    const ics = unfold(buildInvite(base()));
    expect(ics).toContain('mailto:interviewer@demo.solarhr.test');
    expect(ics).not.toContain('No Address');
  });

  it('includes the place and the video link when given', () => {
    const ics = unfold(buildInvite(base({ videoLink: 'https://meet.example.test/abc' })));
    expect(ics).toContain('LOCATION:Head office\\, Room 2');
    expect(ics).toContain('URL:https://meet.example.test/abc');
  });

  it('uses CRLF line endings and folds lines to 75 octets', () => {
    const ics = buildInvite(base({ title: 'x'.repeat(200) }));
    for (const line of ics.split('\r\n'))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics).not.toMatch(/[^\r]\n/);
  });
});

describe('text helpers', () => {
  it('escapes the characters iCalendar reserves', () => {
    expect(escapeText('a, b; c\\d\ne')).toBe('a\\, b\\; c\\\\d\\ne');
  });
  it('never splits a multi-byte character when folding', () => {
    const line = `SUMMARY:${'é'.repeat(60)}`;
    const folded = foldLine(line);
    expect(folded.replace(/\r\n /g, '')).toBe(line);
  });
});
