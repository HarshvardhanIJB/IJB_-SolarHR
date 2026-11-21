import { describe, expect, it } from 'vitest';
import { addMinutes, describeInstant, utcToZoned, zonedToUtc } from './time';

describe('zonedToUtc', () => {
  it('reads the wall clock of the organisation, not of the machine', () => {
    // India is UTC+5:30 all year.
    expect(zonedToUtc('2026-11-20', '10:00', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-11-20T04:30:00.000Z',
    );
    expect(zonedToUtc('2026-11-20', '00:15', 'Asia/Kolkata')?.toISOString()).toBe(
      '2026-11-19T18:45:00.000Z',
    );
  });

  it('follows daylight saving where a zone has it', () => {
    expect(zonedToUtc('2026-07-01', '09:00', 'Europe/London')?.toISOString()).toBe(
      '2026-07-01T08:00:00.000Z',
    );
    expect(zonedToUtc('2026-12-01', '09:00', 'Europe/London')?.toISOString()).toBe(
      '2026-12-01T09:00:00.000Z',
    );
  });

  it('refuses impossible input', () => {
    expect(zonedToUtc('2026-02-30', '10:00', 'Asia/Kolkata')).toBeNull();
    expect(zonedToUtc('2026-11-20', '25:00', 'Asia/Kolkata')).toBeNull();
    expect(zonedToUtc('20 Nov', '10:00', 'Asia/Kolkata')).toBeNull();
  });

  it('round-trips with utcToZoned', () => {
    const at = zonedToUtc('2026-11-20', '16:45', 'Asia/Kolkata')!;
    expect(utcToZoned(at, 'Asia/Kolkata')).toEqual({ date: '2026-11-20', time: '16:45' });
    expect(utcToZoned(at, 'UTC')).toEqual({ date: '2026-11-20', time: '11:15' });
  });
});

describe('describeInstant', () => {
  it('prints date, time and zone in the organisation zone', () => {
    const at = zonedToUtc('2026-11-20', '14:30', 'Asia/Kolkata')!;
    const text = describeInstant(at, 'Asia/Kolkata');
    expect(text.date).toContain('20');
    expect(text.date).toContain('Nov');
    expect(text.time.toLowerCase()).toBe('2:30 pm');
    expect(text.zone).toMatch(/IST|GMT\+5:30/);
  });
});

describe('addMinutes', () => {
  it('adds a duration', () => {
    expect(addMinutes(new Date('2026-11-20T04:30:00Z'), 45).toISOString()).toBe(
      '2026-11-20T05:15:00.000Z',
    );
  });
});
