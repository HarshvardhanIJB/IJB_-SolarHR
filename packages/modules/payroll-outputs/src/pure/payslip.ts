import type { LeaveFigures } from './layout-model';
import { amountInWords } from './words';
import { columnKey, type FigureTotals, type StoredLine } from './register';

/*
 * A payslip, assembled from what a locked run stored for one person. Nothing is recomputed: lines,
 * totals and the tax summary are copied; year to date adds this slip to the person's earlier slips
 * of the same tax year by line.
 */

export const PAYSLIP_LAYOUT_VERSION = 1;

export interface SlipLine {
  key: string;
  label: string;
  section: string;
  amount: bigint;
  ytd: bigint;
  /** The month the line belongs to (first day), when it is not this period's own. */
  forPeriod: string | null;
}

/** Facts a company's layout may print that the product's own slip does not. */
export interface SlipFacts {
  /** The person's title, when one is held. */
  title: string | null;
  /** Thousandths of a day, over the attendance period the run used; null when it used none. */
  presentMilli: number | null;
  /** Days of earlier months' loss of pay paid back in this run. */
  arrearMilli: number | null;
  weeklyOffs: number | null;
  holidays: number | null;
}

/** A deduction that was only partly taken: what was, what waits for a later month, and why. */
export interface SlipCarried {
  label: string;
  taken: bigint;
  carried: bigint;
  /** DEDUCTION_CAP | NET_PAY_INSUFFICIENT | NEGATIVE_NET */
  reason: string;
}

export interface SlipTax {
  /** `new` or `old`, as applied. */
  regime: string;
  taxYear: string;
  taxableIncome: bigint | null;
  taxForYear: bigint;
  deductedSoFar: bigint | null;
  thisPeriod: bigint;
}

export interface PayslipData {
  layout: number;
  kind: 'regular' | 'supplementary' | 'off_cycle';
  period: { from: string; to: string };
  payDate: string;
  employer: { name: string; legalName: string; addressLines: string[] };
  employee: {
    name: string;
    employeeCode: string | null;
    title: string | null;
    department: string | null;
    grade: string | null;
    location: string | null;
    joined: string | null;
    pan: string | null;
    uan: string | null;
    /** ESI insurance number, masked like the PAN. Slips made before it was added have none. */
    esic?: string | null;
  };
  /** The bank account the pay goes to, masked ("Demo Bank ••••0101"). */
  bank: string | null;
  days: { employed: string; payable: string; lossOfPay: string } | null;
  earnings: SlipLine[];
  deductions: SlipLine[];
  /** The employer's own contributions: shown apart, not part of the person's pay. */
  employerLines: SlipLine[];
  totals: {
    gross: bigint;
    deductions: bigint;
    net: bigint;
    employerContributions: bigint;
    ytdGross: bigint;
    ytdDeductions: bigint;
    ytdNet: bigint;
  };
  netInWords: string;
  tax: SlipTax | null;
  /** Names of rules used that are not yet verified. */
  unverifiedRules: string[];
  /** A released hold: the month the pay was calculated in (first day). */
  releasedFrom: string | null;
  /**
   * WP-39: a payment advice for someone paid after they left: their last day. No days or attendance.
   * Slips made before it was added have none.
   */
  afterExit?: { exitDate: string } | null;
  /**
   * Pay of earlier months of this tax year was brought in from before this product: the year-to-date
   * columns do not hold it. Present only where so.
   */
  earlierPayElsewhere?: true;
  /** Deductions carried to a later month. Present only when something is carried. */
  carried?: SlipCarried[];
  /** Slips made before a company could set its layout have neither of these. */
  facts?: SlipFacts;
  leave?: LeaveFigures[];
}

export interface YtdBefore {
  /** Sum of this-period amounts by line key over the person's earlier slips of the tax year. */
  byKey: ReadonlyMap<string, bigint>;
  gross: bigint;
  deductions: bigint;
  net: bigint;
}

export interface PayslipSource {
  kind: PayslipData['kind'];
  period: { from: string; to: string };
  payDate: string;
  employer: PayslipData['employer'];
  employee: PayslipData['employee'];
  bank: string | null;
  days: PayslipData['days'];
  lines: readonly StoredLine[];
  totals: FigureTotals;
  tax: SlipTax | null;
  before: YtdBefore;
  unverifiedRules: readonly string[];
  releasedFrom: string | null;
  afterExit?: { exitDate: string } | null;
  earlierPayElsewhere?: boolean;
  carried?: readonly SlipCarried[];
  facts?: SlipFacts;
  leave?: readonly LeaveFigures[];
}

/**
 * What of the engine's carry-forwards belongs on the slip: each with the line it was cut from, so it
 * has that line's words. A carry-forward with no line of its own (a negative net) has its own line.
 */
export function carriedOf(
  lines: readonly StoredLine[],
  carryForwards: readonly { code: string; amount: string; reason: string }[],
): SlipCarried[] {
  return carryForwards.flatMap((c) => {
    const codes = [
      c.code,
      `recovery.${c.code}`,
      `deduction.${c.code}`,
      `carried.${c.code}`,
      `adjustment.${c.code}`,
    ];
    const line = lines.find((l) => codes.includes(l.code));
    if (!line) return [];
    // A negative net has one line, the amount added so that net is nil: nothing was taken for it.
    const taken = c.reason === 'NEGATIVE_NET' ? 0n : line.amount;
    return [{ label: line.label, taken, carried: BigInt(c.amount), reason: c.reason }];
  });
}

/** Joins lines of the same key (a column) into one slip line, keeping the first label. */
function fold(lines: readonly StoredLine[], before: YtdBefore): SlipLine[] {
  const out = new Map<string, SlipLine>();
  for (const line of lines) {
    const key = line.section === 'adjustments' ? `${columnKey(line)}|${line.code}` : lineKey(line);
    const row = out.get(key);
    if (row) {
      row.amount += line.amount;
      row.ytd += line.amount;
    } else {
      out.set(key, {
        key,
        label: line.label,
        section: line.section,
        amount: line.amount,
        ytd: (before.byKey.get(key) ?? 0n) + line.amount,
        forPeriod: line.forPeriod,
      });
    }
  }
  return [...out.values()];
}

/** Lines of a period (arrears, late loss of pay, adjustments) keep their own key: they are named apart. */
function lineKey(line: StoredLine): string {
  return line.code;
}

const SECTION_RANK: Record<string, number> = {
  earnings: 0,
  arrears: 1,
  late_loss_of_pay: 2,
  loss_of_pay_taken_back: 3,
  adjustments: 4,
  statutory: 5,
  deductions: 6,
  recoveries: 7,
  employer: 8,
};

const byRank = (a: SlipLine, b: SlipLine) =>
  (SECTION_RANK[a.section] ?? 9) - (SECTION_RANK[b.section] ?? 9);

export function assemblePayslip(source: PayslipSource): PayslipData {
  const earn = source.lines.filter((l) => l.effect === 'earning');
  const ded = source.lines.filter((l) => l.effect === 'deduction');
  const emp = source.lines.filter((l) => l.effect === 'employer');
  const earnings = fold(earn, source.before).sort(byRank);
  const deductions = fold(ded, source.before).sort(byRank);
  const employerLines = fold(emp, source.before);
  const { gross, deductions: dedTotal, net, employerContributions } = source.totals;
  return {
    layout: PAYSLIP_LAYOUT_VERSION,
    kind: source.kind,
    period: source.period,
    payDate: source.payDate,
    employer: source.employer,
    employee: source.employee,
    bank: source.bank,
    days: source.days,
    earnings,
    deductions,
    employerLines,
    totals: {
      gross,
      deductions: dedTotal,
      net,
      employerContributions,
      ytdGross: source.before.gross + gross,
      ytdDeductions: source.before.deductions + dedTotal,
      ytdNet: source.before.net + net,
    },
    netInWords: amountInWords(net),
    tax: source.tax,
    unverifiedRules: [...source.unverifiedRules],
    releasedFrom: source.releasedFrom,
    ...(source.afterExit ? { afterExit: source.afterExit, days: null } : {}),
    ...(source.earlierPayElsewhere ? { earlierPayElsewhere: true as const } : {}),
    ...(source.carried?.length ? { carried: [...source.carried] } : {}),
    ...(source.facts ? { facts: source.facts } : {}),
    ...(source.leave ? { leave: [...source.leave] } : {}),
  };
}

/** This slip's own amounts by line key, for the year to date of later slips. */
export function slipAmounts(data: PayslipData): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const l of [...data.earnings, ...data.deductions, ...data.employerLines])
    out.set(l.key, (out.get(l.key) ?? 0n) + l.amount);
  return out;
}

/** Adds the earlier slips of the tax year together. */
export function ytdBefore(earlier: readonly PayslipData[]): YtdBefore {
  const byKey = new Map<string, bigint>();
  let gross = 0n;
  let deductions = 0n;
  let net = 0n;
  for (const slip of earlier) {
    for (const [k, v] of slipAmounts(slip)) byKey.set(k, (byKey.get(k) ?? 0n) + v);
    gross += slip.totals.gross;
    deductions += slip.totals.deductions;
    net += slip.totals.net;
  }
  return { byKey, gross, deductions, net };
}

/** Picks the lines of a stored tax sheet summary (see the run's person sheet). */
export interface TaxSheetLike {
  taxYear: string;
  regime: { applied: string };
  regimes: {
    regime: string;
    annualTax: string;
    lines: { key: string; amount: string }[];
  }[];
  tds: { amount: string; lines: { key: string; amount: string }[] };
}

export function taxSummaryOf(sheet: TaxSheetLike): SlipTax {
  const applied = sheet.regimes.find((r) => r.regime === sheet.regime.applied) ?? sheet.regimes[0];
  const find = (lines: { key: string; amount: string }[], suffix: string) => {
    const line = lines.find(
      (l) => l.key === suffix || l.key.endsWith(`.${suffix}`) || l.key.endsWith(suffix),
    );
    return line ? BigInt(line.amount) : null;
  };
  const here = find(sheet.tds.lines, 'deducted_here');
  const previous = find(sheet.tds.lines, 'deducted_previous');
  return {
    regime: sheet.regime.applied,
    taxYear: sheet.taxYear,
    taxableIncome: applied ? find(applied.lines, 'income.taxable') : null,
    taxForYear: applied ? BigInt(applied.annualTax) : 0n,
    deductedSoFar: here === null && previous === null ? null : (here ?? 0n) + (previous ?? 0n),
    thisPeriod: BigInt(sheet.tds.amount),
  };
}

/**
 * The earlier slips that count toward the year to date: same tax year (from its first day, taken
 * from the stored tax sheet) and made by a run locked before this one. Without a tax year start the
 * year to date is this slip alone.
 */
export function selectEarlier<T extends { periodFrom: string; lockedAt: string }>(
  candidates: readonly T[],
  current: { taxYearStart: string | null; lockedAt: string; taxYearEnd?: string | null },
): T[] {
  const start = current.taxYearStart;
  if (start === null) return [];
  // The end bounds a release slip to its held month's year: slips of a later year are not its.
  const end = current.taxYearEnd ?? null;
  const inYear = (from: string) => from >= start && (end === null || from <= end);
  return candidates.filter((c) => inYear(c.periodFrom) && c.lockedAt < current.lockedAt);
}
