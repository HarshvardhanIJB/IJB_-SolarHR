import type { ScopedSession } from '@solarhr/core';
import { closedPersonMonth, paysExtra, personMonthAsOf } from '@solarhr/module-period-close';
import { COUNTRY } from './constants';
import { policyBook, readPolicy } from './policy';
import { overtimeWageMissing, priceExtras, type ExtrasInput } from './pure/extras';

/*
 * The overtime and holiday-work pay of one closed month for someone no regular run takes: a leaver
 * whose settlement went ahead without it. The hours are the month's snapshot, priced as a run would
 * price them, with the wages the settlement was worked from. Called with the system session.
 */

export interface MonthWages {
  ordinary: bigint;
  code: bigint;
  state: string | null;
}

/** Null while the month is open, or where its pay cannot be worked out (it stays owed). */
export async function priceClosedMonth(
  s: ScopedSession,
  input: {
    personId: string;
    legalEntityId: string;
    periodFrom: string;
    payDate: string;
    wages: MonthWages;
    /** Price the month as it stood then, rather than as it stands. */
    asOf?: Date;
  },
): Promise<{
  overtime: bigint;
  holiday: bigint;
  category: { overtime: string; holiday: string };
} | null> {
  const row = input.asOf
    ? await personMonthAsOf(s, { ...input, at: input.asOf })
    : await closedPersonMonth(s, input);
  if (!row) return null;
  const book = await policyBook(s);
  const policy = readPolicy(book, input.payDate);
  const category = {
    overtime: policy.overtimeCategory,
    holiday: policy.holidayWorkCategory,
  };
  if (!paysExtra(row)) return { overtime: 0n, holiday: 0n, category };
  const extras: ExtrasInput = {
    book,
    scope: { country: COUNTRY, ...(input.wages.state ? { state: input.wages.state } : {}) },
    payDate: input.payDate,
    policy: policy.policy,
    ordinaryWage: input.wages.ordinary,
    codeWage: input.wages.code,
    overtimeMinutes: row.overtimeMinutes,
    holidayClaims: row.holidayWork.length,
    offDayClaims: row.holidayWork.length,
    statutory: row.overtimeStatutory,
    overtimeCategory: category.overtime,
    holidayWorkCategory: category.holiday,
  };
  if (overtimeWageMissing(extras)) return null;
  const priced = priceExtras(extras);
  const amount = (code: string) =>
    priced.find((x) => x.earning.code === code)?.earning.amount ?? 0n;
  return { overtime: amount('ot.overtime'), holiday: amount('ot.holiday_work'), category };
}
