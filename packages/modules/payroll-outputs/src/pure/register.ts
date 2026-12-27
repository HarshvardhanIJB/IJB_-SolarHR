import type { LeaveFigures } from './layout-model';
import { sum } from './money';

/*
 * The salary register: one row per person, one column per pay line, totals per column and per group.
 * Everything here adds stored amounts; nothing is recomputed or rounded. A register that does not add
 * up to the run's own totals, to the paisa, is refused (`checkAgainstRun`).
 */

export type LineEffect = 'earning' | 'deduction' | 'employer';

/** A line as stored with a person: the words are the run screens' words, the amount is paise. */
export interface StoredLine {
  code: string;
  section: string;
  effect: LineEffect;
  label: string;
  amount: bigint;
  forPeriod: string | null;
  /**
   * The amount by the parts of the month, where a rule changed inside it. The run does not store
   * these yet; a register column can split once it does.
   */
  parts?: { from: string; to: string; amount: bigint }[];
}

/** What a company's register may print that the run does not hold, read when the run is locked. */
export interface RegisterFacts {
  title: string | null;
  department: string | null;
  location: string | null;
  presentMilli: number | null;
  weeklyOffs: number | null;
  holidays: number | null;
  arrearMilli: number | null;
  /** The person's title, when one is held (printed by a payslip of held pay). */
  honorific: string | null;
  leave: LeaveFigures[] | null;
  /** From registered figure sources (paise); a figure with no source is absent. */
  figures: { gratuityProvision?: bigint; insuranceCost?: bigint };
}

export interface FigureTotals {
  gross: bigint;
  deductions: bigint;
  net: bigint;
  employerContributions: bigint;
  employerCost: bigint;
}

export interface Dimensions {
  departmentId: string | null;
  costCentreId: string | null;
  gradeId: string | null;
  legalEntityId: string | null;
  locationId: string | null;
}

export interface RegisterPerson {
  personId: string;
  employmentId: string;
  employeeCode: string | null;
  name: string;
  state: 'included' | 'held';
  mode: 'full' | 'one_off' | 'release';
  dims: Dimensions;
  time: { employedDays: string; basisDays: string; payableDays: string; lopDays: string } | null;
  lines: StoredLine[];
  totals: FigureTotals;
  /** Paid by the run: own net unless held, plus a released hold. */
  payNet: bigint;
  /** Own net of this row's calculation. */
  ownNet: bigint;
  heldNet: bigint;
  releasedNet: bigint;
  /** For a released hold: the month it was calculated in, as the first day (YYYY-MM-DD). */
  releasedFromPeriod: string | null;
  /** Rows written before a company could set its layout have none. */
  facts?: RegisterFacts;
}

/** Sections whose lines are grouped into one column each (they carry the month they belong to). */
const GROUPED_SECTIONS = new Set([
  'arrears',
  'late_loss_of_pay',
  'loss_of_pay_taken_back',
  'adjustments',
]);

/** The column (and ledger mapping key) a line belongs to. */
export function columnKey(line: Pick<StoredLine, 'code' | 'section' | 'effect'>): string {
  return GROUPED_SECTIONS.has(line.section) ? `${line.section}:${line.effect}` : line.code;
}

export interface RegisterColumn {
  key: string;
  label: string;
  effect: LineEffect;
  section: string;
}

const SECTION_ORDER = [
  'earnings',
  'arrears',
  'late_loss_of_pay',
  'loss_of_pay_taken_back',
  'adjustments',
  'statutory',
  'deductions',
  'recoveries',
  'employer',
];
const GROUP_LABEL: Record<string, string> = {
  arrears: 'Arrears',
  late_loss_of_pay: 'Late loss of pay',
  loss_of_pay_taken_back: 'Loss of pay taken back',
  adjustments: 'Adjustments',
};

const EFFECT_ORDER: Record<LineEffect, number> = { earning: 0, deduction: 1, employer: 2 };

/** Every column any person has, earnings first, then deductions, then the employer's lines. */
export function registerColumns(people: readonly RegisterPerson[]): RegisterColumn[] {
  const seen = new Map<string, RegisterColumn & { first: number }>();
  let order = 0;
  for (const person of people)
    for (const line of person.lines) {
      const key = columnKey(line);
      if (seen.has(key)) continue;
      seen.set(key, {
        key,
        label: GROUPED_SECTIONS.has(line.section)
          ? `${GROUP_LABEL[line.section] ?? line.section}${line.effect === 'deduction' ? ' (deduction)' : ''}`
          : line.label,
        effect: line.effect,
        section: line.section,
        first: order++,
      });
    }
  return [...seen.values()]
    .sort(
      (a, b) =>
        EFFECT_ORDER[a.effect] - EFFECT_ORDER[b.effect] ||
        SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section) ||
        a.first - b.first,
    )
    .map(({ first: _first, ...column }) => column);
}

/** The person's amount in every column (a column may take several lines). */
export function amountsOf(person: RegisterPerson): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const line of person.lines) {
    const key = columnKey(line);
    out.set(key, (out.get(key) ?? 0n) + line.amount);
  }
  return out;
}

export function columnTotals(people: readonly RegisterPerson[]): Map<string, bigint> {
  const out = new Map<string, bigint>();
  for (const person of people)
    for (const [key, value] of amountsOf(person)) out.set(key, (out.get(key) ?? 0n) + value);
  return out;
}

export function sumTotals(people: readonly Pick<RegisterPerson, 'totals'>[]): FigureTotals {
  return {
    gross: sum(people.map((p) => p.totals.gross)),
    deductions: sum(people.map((p) => p.totals.deductions)),
    net: sum(people.map((p) => p.totals.net)),
    employerContributions: sum(people.map((p) => p.totals.employerContributions)),
    employerCost: sum(people.map((p) => p.totals.employerCost)),
  };
}

export interface Mismatch {
  field: string;
  expected: bigint;
  actual: bigint;
  personId?: string;
}

/** What the run says its totals are (paise). */
export interface RunFigures extends FigureTotals {
  heldNet: bigint;
  releasedNet: bigint;
  payNet: bigint;
}

/** Differences between the register and the run's own stored totals; empty when they agree to the paisa. */
export function checkAgainstRun(people: readonly RegisterPerson[], run: RunFigures): Mismatch[] {
  const totals = sumTotals(people);
  const actual: Record<string, bigint> = {
    ...totals,
    heldNet: sum(people.map((p) => p.heldNet)),
    releasedNet: sum(people.map((p) => p.releasedNet)),
    payNet: sum(people.map((p) => p.payNet)),
  };
  const out: Mismatch[] = [];
  for (const field of Object.keys(actual)) {
    const expected = (run as unknown as Record<string, bigint>)[field]!;
    if (expected !== actual[field]) out.push({ field, expected, actual: actual[field]! });
  }
  for (const p of people) {
    const earnings = sum(p.lines.filter((l) => l.effect === 'earning').map((l) => l.amount));
    const deductions = sum(p.lines.filter((l) => l.effect === 'deduction').map((l) => l.amount));
    if (earnings !== p.totals.gross)
      out.push({
        field: 'lines.gross',
        expected: p.totals.gross,
        actual: earnings,
        personId: p.personId,
      });
    if (deductions !== p.totals.deductions)
      out.push({
        field: 'lines.deductions',
        expected: p.totals.deductions,
        actual: deductions,
        personId: p.personId,
      });
    if (p.lines.length > 0 && p.totals.gross - p.totals.deductions !== p.totals.net)
      out.push({
        field: 'person.net',
        expected: p.totals.gross - p.totals.deductions,
        actual: p.totals.net,
        personId: p.personId,
      });
  }
  return out;
}

export interface GroupTotals extends FigureTotals {
  key: string;
  headcount: number;
  payNet: bigint;
  heldNet: bigint;
  releasedNet: bigint;
}

/** Totals per group (a department, a grade…), by the key a caller picks. */
export function groupTotals(
  people: readonly RegisterPerson[],
  keyOf: (p: RegisterPerson) => string,
): GroupTotals[] {
  const groups = new Map<string, RegisterPerson[]>();
  for (const p of people) {
    const key = keyOf(p);
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return [...groups.entries()].map(([key, members]) => ({
    key,
    headcount: members.length,
    ...sumTotals(members),
    payNet: sum(members.map((p) => p.payNet)),
    heldNet: sum(members.map((p) => p.heldNet)),
    releasedNet: sum(members.map((p) => p.releasedNet)),
  }));
}

/** The state the register shows for a person: paid, held or released (a released hold is paid by this run). */
export type RegisterState = 'paid' | 'held' | 'released';
export function registerState(p: Pick<RegisterPerson, 'state' | 'releasedNet'>): RegisterState {
  if (p.state === 'held') return 'held';
  return p.releasedNet > 0n ? 'released' : 'paid';
}
