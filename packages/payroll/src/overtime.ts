/*
 * The money for statutory overtime. Pure: wages and minutes come in, paise come out. The multiple and
 * the divisor are read from the `worker_protection` pack by the caller; nothing statutory is here.
 *
 * The pay is the multiple of the hourly rate of wages (the month's wages over the day divisor and the
 * daily hours), in whole paise, rounded up to the next rupee once on the period's total, so that it is
 * never under the statutory rate.
 */

export interface OvertimeRate {
  /** The month's wages as the Labour Codes define them, in paise. */
  wagePaise: bigint;
  /** The multiple of the ordinary rate, in hundredths (200 is twice). */
  multipleHundredths: number;
  /** Days a month's wages are divided over. */
  dayDivisor: number;
  dailyMinutes: number;
}

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
const lesser = (a: bigint, b: bigint): bigint => (a < b ? a : b);

/** The pay for so many overtime minutes: whole paise, rounded up to the next rupee. */
export function statutoryOvertimePay(rate: OvertimeRate, minutes: number): bigint {
  if (!Number.isInteger(minutes) || minutes < 0)
    throw new RangeError('minutes must be a non-negative integer');
  const due = ceilDiv(
    rate.wagePaise * BigInt(rate.multipleHundredths) * BigInt(minutes),
    100n * BigInt(rate.dayDivisor) * BigInt(rate.dailyMinutes),
  );
  return ceilDiv(due, 100n) * 100n;
}

export interface OvertimeDue {
  paise: bigint;
  /** Which figure is paid: the company's own formula or the statutory one. */
  basis: 'company' | 'statutory';
  /** What the holiday-work pay already covers of the weekly-off hours. */
  alreadyPaidPaise: bigint;
}

/**
 * What is paid as overtime: the company's formula, or the statutory figure where that is more and the
 * company has chosen to pay at least it. Where weekly-off work is also paid as holiday work and the
 * company pays the larger of the two (not both), what that line covers of those hours comes off, so
 * one hour is never paid twice and the two together are never under the figure chosen. It comes off
 * week by week: holiday pay for one week's day off never cancels another week's overtime.
 */
export function overtimeDue(input: {
  companyPaise: bigint;
  /** The statutory figure; null unless it is the floor. */
  statutoryPaise: bigint | null;
  /**
   * Each week whose days off added overtime: the price of what they added by the company's formula
   * (0 where it counts none) and by the statute, and the holiday-work pay for those days off.
   */
  offWeeks: readonly { companyPaise: bigint; statutoryPaise: bigint; holidayPaise: bigint }[];
  weeklyOffMoney: 'larger' | 'both';
}): OvertimeDue {
  const net = (paise: bigint, figure: 'companyPaise' | 'statutoryPaise') => {
    const alreadyPaidPaise =
      input.weeklyOffMoney === 'larger'
        ? input.offWeeks.reduce((sum, w) => sum + lesser(w[figure], w.holidayPaise), 0n)
        : 0n;
    const left = paise - alreadyPaidPaise;
    return { paise: left > 0n ? left : 0n, alreadyPaidPaise };
  };
  const company = net(input.companyPaise, 'companyPaise');
  if (input.statutoryPaise === null) return { ...company, basis: 'company' };
  const statutory = net(input.statutoryPaise, 'statutoryPaise');
  return company.paise > statutory.paise
    ? { ...company, basis: 'company' }
    : { ...statutory, basis: 'statutory' };
}
