import { addMonths, monthOf, payPeriodOf, type PayMonth } from './calendar';

/*
 * Pay and tax of months paid before this product paid anyone (opening figures). Two questions, both
 * pure: which months of a tax year must be accounted for before tax is worked out on the rest, and
 * which opening months a run may count. A month is never counted twice: opening figures count only
 * before the first locked run of that person in that legal entity.
 */

/** One month as brought over: what was paid and deducted. Money in paise. */
export interface OpeningMonth {
  /** Pay month, `YYYY-MM`. */
  month: PayMonth;
  taxableSalary: bigint;
  tds: bigint;
  professionalTax: bigint;
  /** Salary for the house-rent test and the house rent allowance received. */
  basicSalary: bigint;
  hraReceived: bigint;
  /** Gross earnings: the half-year professional-tax basis. */
  gross: bigint;
  /** Wages counted for statutory bonus, and the days they were paid for. */
  bonusWage: bigint;
  paidDays: string;
  /** Tax regime applied to the deduction of that month; null where nothing was paid in it. */
  regime: 'new' | 'old' | null;
  /** Covered by Employees' State Insurance that month. */
  esiCovered: boolean;
}

/** A person's employment in one legal entity, as dates. */
export interface EntitySpan {
  legalEntityId: string;
  from: string;
  to: string | null;
}

/** The latest approved version for one legal entity: which months it accounts for. */
export interface OpeningCover {
  legalEntityId: string;
  /** `no_earlier_pay`: a statement that nothing was paid in the months it names. */
  kind: 'figures' | 'no_earlier_pay';
  months: readonly string[];
}

/** The months of the tax year before `runMonth` in which each entity employed the person. */
export function employedMonths(
  spans: readonly EntitySpan[],
  taxYearStart: string,
  runMonth: PayMonth,
): { month: PayMonth; legalEntityId: string }[] {
  const out: { month: PayMonth; legalEntityId: string }[] = [];
  for (let month = monthOf(taxYearStart); month < runMonth; month = addMonths(month, 1)) {
    const { from, to } = payPeriodOf(month);
    const entities = new Set(
      spans
        .filter((s) => s.from <= to && (s.to === null || s.to >= from))
        .map((s) => s.legalEntityId),
    );
    for (const legalEntityId of [...entities].sort()) out.push({ month, legalEntityId });
  }
  return out;
}

/** Employed months that no approved version accounts for, each month once, in order. */
export function uncoveredMonths(
  employed: readonly { month: PayMonth; legalEntityId: string }[],
  covers: readonly OpeningCover[],
): PayMonth[] {
  const missing = employed.filter(
    (e) => !covers.some((c) => c.legalEntityId === e.legalEntityId && c.months.includes(e.month)),
  );
  return [...new Set(missing.map((e) => e.month))].sort();
}

export type OpeningStanding =
  /** Nothing to bring over: not employed in an earlier month of the year, or all accounted for. */
  | { state: 'complete'; missing: [] }
  /** Tax must not be worked out: earlier months are unaccounted for. */
  | { state: 'missing'; missing: PayMonth[] }
  /**
   * This product has already worked out their tax this year without those months. Not blocked
   * (stopping now would not undo it), but named: the months can still be brought over.
   */
  | { state: 'gap'; missing: PayMonth[] };

export function openingStanding(args: {
  spans: readonly EntitySpan[];
  taxYearStart: string;
  runMonth: PayMonth;
  covers: readonly OpeningCover[];
  /** First pay month this product paid them, per legal entity, in this tax year (full rows only). */
  firstPaid: ReadonlyMap<string, PayMonth>;
  /**
   * Months whose pay their own pay group locked without paying them: the run counts each as a month
   * that paid nothing, unless figures were brought in for it (those win).
   */
  knownNil?: ReadonlySet<PayMonth> | undefined;
}): OpeningStanding {
  const employed = employedMonths(args.spans, args.taxYearStart, args.runMonth).filter(
    (e) => !args.knownNil?.has(e.month),
  );
  if (args.firstPaid.size === 0) {
    const missing = uncoveredMonths(employed, args.covers);
    return missing.length === 0
      ? { state: 'complete', missing: [] }
      : { state: 'missing', missing };
  }
  // Months the product paid them (in any entity) are accounted for by its own results.
  const first = [...args.firstPaid.values()].sort()[0]!;
  const missing = uncoveredMonths(
    employed.filter((e) => e.month < first),
    args.covers,
  );
  return missing.length === 0 ? { state: 'complete', missing: [] } : { state: 'gap', missing };
}

/**
 * The opening months a run of `runMonth` may count: of this tax year, before the run's month, and
 * before the first locked run of that legal entity (`firstLocked`).
 */
export function countedOpeningMonths<T extends { month: PayMonth; legalEntityId: string }>(
  months: readonly T[],
  args: {
    taxYear: { start: string; end: string };
    runMonth: PayMonth;
    firstLocked: ReadonlyMap<string, PayMonth>;
  },
): T[] {
  const start = monthOf(args.taxYear.start);
  const end = monthOf(args.taxYear.end);
  return months.filter((m) => {
    const locked = args.firstLocked.get(m.legalEntityId);
    return (
      m.month >= start &&
      m.month <= end &&
      m.month < args.runMonth &&
      (locked === undefined || m.month < locked)
    );
  });
}
