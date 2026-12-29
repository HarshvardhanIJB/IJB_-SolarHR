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
 * one hour is never paid twice and the two together are never under the figure chosen.
 */
export function overtimeDue(input: {
  companyPaise: bigint;
  /** What the company's formula gives for the hours weekly-off work added; 0 where it counts none. */
  companyOffDayPaise: bigint;
  /** The statutory figure and its weekly-off part; null unless it is the floor. */
  statutory: { paise: bigint; offDayPaise: bigint } | null;
  /** Holiday-work pay for the same days off. */
  offDayHolidayPaise: bigint;
  /**
   * Days off before the period whose hours it pays, in a week straddling its start: their price, and
   * what holiday-work pay for them was not already netted last period.
   */
  carried?: { companyPaise: bigint; statutoryPaise: bigint; holidayPaise: bigint };
  weeklyOffMoney: 'larger' | 'both';
}): OvertimeDue {
  const net = (paise: bigint, offDayPaise: bigint, carriedPaise: bigint) => {
    const alreadyPaidPaise =
      input.weeklyOffMoney === 'larger'
        ? lesser(offDayPaise, input.offDayHolidayPaise) +
          lesser(carriedPaise, input.carried?.holidayPaise ?? 0n)
        : 0n;
    const left = paise - alreadyPaidPaise;
    return { paise: left > 0n ? left : 0n, alreadyPaidPaise };
  };
  const company = net(
    input.companyPaise,
    input.companyOffDayPaise,
    input.carried?.companyPaise ?? 0n,
  );
  if (!input.statutory) return { ...company, basis: 'company' };
  const statutory = net(
    input.statutory.paise,
    input.statutory.offDayPaise,
    input.carried?.statutoryPaise ?? 0n,
  );
  return company.paise > statutory.paise
    ? { ...company, basis: 'company' }
    : { ...statutory, basis: 'statutory' };
}
