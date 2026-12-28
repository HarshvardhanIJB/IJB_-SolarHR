import { describe, expect, it } from 'vitest';
import { noticeDaysServed } from './served';

/* 1 March 2027 is a Monday; 6–7 and 13–14 are weekends. */
const week = (marks: string, start = 1) =>
  [...marks].map((m, i) => ({
    date: `2027-03-${String(start + i).padStart(2, '0')}`,
    status: m === 'p' ? 'present' : m === 'o' ? 'weekly_off' : 'absent',
  }));
const range = { from: '2027-03-01', to: '2027-03-14', leave: [] };

describe('notice served during an absence', () => {
  it('counts days attended and the days off between them, never days absent', () => {
    const days = week('pppppooaaaaaoo');
    expect(noticeDaysServed({ ...range, today: '2027-03-15', days })).toEqual({
      served: 7,
      absent: 7,
      toCome: 0,
      unknown: [],
    });
  });

  it('counts a day worked from home or on duty as attended, as attendance does', () => {
    const days = week('pppppooaaaaaoo').map((d, i) => ({
      ...d,
      status: d.status !== 'present' ? d.status : i < 3 ? 'work_from_home' : 'on_duty',
    }));
    expect(noticeDaysServed({ ...range, today: '2027-03-15', days })).toMatchObject({
      served: 7,
      absent: 7,
    });
  });

  it('counts approved leave, and a day off at the start before days worked', () => {
    const days = week('oppppooaaaaaoo');
    const served = noticeDaysServed({
      ...range,
      today: '2027-03-15',
      days,
      leave: [{ from: '2027-03-08', to: '2027-03-09' }],
    });
    // 1st (before worked days), 2nd–5th, its weekend, and the two days of leave.
    expect(served).toEqual({ served: 9, absent: 5, toCome: 0, unknown: [] });
  });

  it('counts days still to come until they have passed', () => {
    const days = week('aa');
    expect(noticeDaysServed({ ...range, today: '2027-03-03', days })).toEqual({
      served: 12,
      absent: 2,
      toCome: 12,
      unknown: [],
    });
  });

  it('takes a working day with no record as unknown, never as served or absent', () => {
    // Nothing on record from the 3rd on; the calendar says which days were off.
    const served = noticeDaysServed({
      ...range,
      today: '2027-03-15',
      days: week('pp'),
      off: ['2027-03-06', '2027-03-07', '2027-03-13', '2027-03-14'],
    });
    expect(served).toEqual({
      served: 2,
      absent: 0,
      toCome: 0,
      unknown: [
        '2027-03-03',
        '2027-03-04',
        '2027-03-05',
        '2027-03-08',
        '2027-03-09',
        '2027-03-10',
        '2027-03-11',
        '2027-03-12',
      ],
    });
  });
});
