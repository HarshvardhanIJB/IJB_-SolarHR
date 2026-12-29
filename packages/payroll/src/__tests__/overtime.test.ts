import { describe, expect, it } from 'vitest';
import { overtimeDue, statutoryOvertimePay } from '../overtime';

/*
 * Hand-worked figures. Invented wages of ₹26,000 a month: a day is 26,000 / 26 = ₹1,000, an hour of
 * eight ₹125, and overtime at twice ₹250 an hour.
 */

const RATE = {
  wagePaise: 2_600_000n,
  multipleHundredths: 200,
  dayDivisor: 26,
  dailyMinutes: 480,
};

describe('the pay for statutory overtime', () => {
  it('is twice the hourly rate: ten hours ₹2,500, eight ₹2,000', () => {
    expect(statutoryOvertimePay(RATE, 600)).toBe(250_000n);
    expect(statutoryOvertimePay(RATE, 480)).toBe(200_000n);
  });

  it('rounds up to the next rupee, so it is never under twice the rate', () => {
    // 2,500,001 x 2 x 30 / (26 x 480) = 12,019.24 paise: ₹121.
    expect(statutoryOvertimePay({ ...RATE, wagePaise: 2_500_001n }, 30)).toBe(12_100n);
  });
});

describe('what is paid', () => {
  const none = { offWeeks: [], weeklyOffMoney: 'larger' as const };

  it('is the company formula where the statutory figure is not a floor', () => {
    expect(overtimeDue({ ...none, companyPaise: 222_222n, statutoryPaise: null })).toMatchObject({
      paise: 222_222n,
      basis: 'company',
    });
  });

  it('is the larger of the two where it is', () => {
    expect(
      overtimeDue({ ...none, companyPaise: 300_000n, statutoryPaise: 250_000n }),
    ).toMatchObject({ paise: 300_000n, basis: 'company' });
    expect(
      overtimeDue({ ...none, companyPaise: 222_222n, statutoryPaise: 250_000n }),
    ).toMatchObject({ paise: 250_000n, basis: 'statutory' });
  });

  it('never pays a weekly-off hour twice, and never leaves the two together under the floor', () => {
    const week = { companyPaise: 0n, statutoryPaise: 200_000n, holidayPaise: 100_000n };
    const weeklyOff = { companyPaise: 0n, statutoryPaise: 200_000n, offWeeks: [week] };
    // ₹1,000 as holiday work already: ₹1,000 more makes the statutory ₹2,000.
    expect(overtimeDue({ ...weeklyOff, weeklyOffMoney: 'larger' })).toMatchObject({
      paise: 100_000n,
      alreadyPaidPaise: 100_000n,
    });
    expect(overtimeDue({ ...weeklyOff, weeklyOffMoney: 'both' })).toMatchObject({
      paise: 200_000n,
      alreadyPaidPaise: 0n,
    });
  });

  it('takes holiday pay off only the overtime of its own week', () => {
    // One week adds nothing but holiday pay; another adds ₹2,000 and no holiday pay. All is owed.
    expect(
      overtimeDue({
        companyPaise: 0n,
        statutoryPaise: 200_000n,
        offWeeks: [
          { companyPaise: 0n, statutoryPaise: 0n, holidayPaise: 100_000n },
          { companyPaise: 0n, statutoryPaise: 200_000n, holidayPaise: 0n },
        ],
        weeklyOffMoney: 'larger',
      }),
    ).toMatchObject({ paise: 200_000n, alreadyPaidPaise: 0n });
  });
});
