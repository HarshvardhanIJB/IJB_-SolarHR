import { describe, expect, it } from 'vitest';
import { backAfter, certificateDue, nextWorkingDay } from './certificates';
import { weekdayOf } from './dates';

/* 2030-03-04 is a Monday. */
const isOff = (date: string) => weekdayOf(date) === 0 || weekdayOf(date) === 6;

describe('a certificate that is owed', () => {
  it('is not owed before its day, is in time to the last day, then overdue', () => {
    expect(certificateDue('2030-03-11', 3, '2030-03-10')).toBeNull();
    expect(certificateDue('2030-03-11', 3, '2030-03-11')).toEqual({
      since: '2030-03-11',
      by: '2030-03-14',
      overdue: false,
    });
    expect(certificateDue('2030-03-11', 3, '2030-03-14')?.overdue).toBe(false);
    expect(certificateDue('2030-03-11', 3, '2030-03-15')?.overdue).toBe(true);
    expect(certificateDue('2030-03-11', 0, '2030-03-12')?.overdue).toBe(true);
  });

  it('counts the return from the next working day', () => {
    expect(nextWorkingDay('2030-03-08', isOff)).toBe('2030-03-11');
    expect(nextWorkingDay('2030-03-05', isOff)).toBe('2030-03-06');
  });

  it('waits for an extension to end', () => {
    const request = (fromDate: string, toDate: string) => ({
      fromDate,
      toDate,
      backOn: nextWorkingDay(toDate, isOff),
    });
    const first = request('2030-03-04', '2030-03-08');
    const extension = request('2030-03-11', '2030-03-12');
    expect(backAfter(first, [extension])).toMatchObject({
      backOn: '2030-03-13',
      chain: [first, extension],
    });
    // A later spell after a day at work is another absence.
    expect(backAfter(first, [request('2030-03-13', '2030-03-13')]).backOn).toBe('2030-03-11');
  });
});
