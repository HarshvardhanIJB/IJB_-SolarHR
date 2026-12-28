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
 * What is paid as overtime: the larger of the company's formula and the statutory figure. Where
 * weekly-off work is also paid as holiday work and the company pays the larger of the two (not both),
 * what that line covers of the statutory figure for those hours comes off it, so the two together are
 * never under the law and never pay one hour twice.
 */
export function overtimeDue(input: {
  companyPaise: bigint;
  statutoryPaise: bigint;
  /** The statutory price of the minutes that weekly-off work added. */
  offDayPaise: bigint;
  /** Holiday-work pay for the same weekly offs. */
  offDayHolidayPaise: bigint;
  weeklyOffMoney: 'larger' | 'both';
}): OvertimeDue {
  const alreadyPaidPaise =
    input.weeklyOffMoney === 'larger' ? lesser(input.offDayPaise, input.offDayHolidayPaise) : 0n;
  const statutory = input.statutoryPaise - alreadyPaidPaise;
  return input.companyPaise > statutory
    ? { paise: input.companyPaise, basis: 'company', alreadyPaidPaise }
    : { paise: statutory > 0n ? statutory : 0n, basis: 'statutory', alreadyPaidPaise };
}
