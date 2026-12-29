import { describe, expect, it } from 'vitest';
import { buildFeed } from './ics';

describe('calendar feed text', () => {
  const now = new Date('2026-03-01T04:30:00Z');

  it('keeps a title from starting a line or a property of its own', () => {
    const text = buildFeed(
      [
        {
          uid: 'training-1@solarhr',
          title: 'Training: A\rEND:VEVENT\r\nBEGIN:VEVENT\nSUMMARY:x\u2028y; z, w\\',
          start: new Date('2026-03-02T04:30:00Z'),
          end: new Date('2026-03-02T05:30:00Z'),
        },
      ],
      now,
    );
    const lines = text.replaceAll('\r\n ', '').split('\r\n');
    expect(lines.filter((line) => line === 'BEGIN:VEVENT')).toHaveLength(1);
    expect(lines.filter((line) => line.startsWith('SUMMARY:'))).toHaveLength(1);
    expect(text.replaceAll('\r\n', '')).not.toMatch(/[\r\n\u2028]/);
    expect(lines).toContain('DTSTART:20260302T043000Z');
  });

  it('writes whole days with the end the day after the last one', () => {
    const text = buildFeed(
      [{ uid: 'leave-1@solarhr', title: 'Leave', fromDate: '2026-02-27', toDate: '2026-02-28' }],
      now,
    );
    expect(text).toContain('DTSTART;VALUE=DATE:20260227\r\n');
    expect(text).toContain('DTEND;VALUE=DATE:20260301\r\n');
  });
});
