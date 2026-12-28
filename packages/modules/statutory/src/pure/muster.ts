/*
 * A company's monthly muster as data: header, parameter block, legend, columns and totals. The
 * sources are a closed list whose meaning is fixed here; which of them appear, in what order, under
 * which words is the company's layout. Pure and browser-safe.
 */
import { z } from 'zod';

export const MUSTER_FORMAT = 'solarhr.muster-layout/1' as const;

/** The states of a person the product knows; the layout gives each the company's word. */
export const MUSTER_STATUSES = ['live', 'resigned', 'contract_end', 'left', 'not_joined'] as const;
export type MusterStatus = (typeof MUSTER_STATUSES)[number];

export const MUSTER_PARAMETERS = [
  'cycle_start',
  'month',
  'attendance_start',
  'attendance_end',
  'cycle_days',
  'payroll_days',
] as const;
export type MusterParameter = (typeof MUSTER_PARAMETERS)[number];

export const MUSTER_SOURCES = [
  'serial',
  'employee_code',
  'name',
  'status',
  'join_date',
  'exit_date',
  'resignation_date',
  'division',
  'department',
  'location',
  'state_location',
  'reporting_manager',
  'leave_opening',
  'leave_credited',
  'leave_taken',
  'leave_encashment',
  'leave_other',
  'leave_closing',
  'present',
  'absent_blank',
  'leave_without_pay',
  'payroll_days',
  'lop_payroll',
  'payable',
  'days',
  'total',
  'note',
] as const;
export type MusterSource = (typeof MUSTER_SOURCES)[number];

export const MUSTER_DATE_FORMATS = ['DD-MMM-YY', 'DD/MM/YYYY', 'DD-MM-YYYY', 'D MMM YYYY'] as const;
export const MUSTER_DAY_HEADINGS = ['D', 'DD-MMM', 'DD/MM', 'DD-MMM-YY'] as const;
export const MUSTER_MONTH_FORMATS = ['MMM-YY', 'MMM YYYY', 'MMMM YYYY'] as const;
export const MUSTER_PAPERS = ['A4', 'A3'] as const;
export const MUSTER_MAX_COLUMNS = 80;

const word = z.string().trim().min(1).max(30);

export const musterColumnSchema = z.strictObject({
  source: z.enum(MUSTER_SOURCES),
  heading: z.string().trim().max(60),
  /** Leave type codes summed by the leave columns; empty: every type. */
  leaveTypes: z.array(z.string().max(20)).max(20).optional(),
  /** Day codes a total adds up, each counted `weight` times. */
  codes: z
    .array(z.strictObject({ code: z.string().min(1).max(6), weight: z.number().min(0).max(5) }))
    .max(30)
    .optional(),
  /** The name of a free value kept per person per cycle. */
  field: z
    .string()
    .regex(/^[a-z0-9_]{1,30}$/)
    .optional(),
  /** A free value stays until it is changed, instead of starting empty each cycle. */
  carry: z.boolean().optional(),
  /** What a free value shows while nobody has entered one. */
  fallback: z.enum(['reporting_manager']).optional(),
});
export type MusterColumn = z.infer<typeof musterColumnSchema>;

export const musterLayoutSchema = z.strictObject({
  format: z.literal(MUSTER_FORMAT),
  titleLines: z.array(z.string().trim().min(1).max(120)).max(2),
  documentNumber: z.string().trim().max(40),
  revisionNumber: z.string().trim().max(20),
  /** The sheet the PDF is printed on, landscape. */
  paper: z.enum(MUSTER_PAPERS).default('A3'),
  parameters: z
    .array(
      z.strictObject({
        source: z.enum(MUSTER_PARAMETERS),
        label: z.string().trim().min(1).max(60),
      }),
    )
    .max(10),
  dateFormat: z.enum(MUSTER_DATE_FORMATS),
  dayHeading: z.enum(MUSTER_DAY_HEADINGS),
  monthFormat: z.enum(MUSTER_MONTH_FORMATS),
  /** The day basis payroll is told: the days of the cycle, or a fixed number. */
  payrollDays: z.strictObject({
    basis: z.enum(['cycle', 'fixed']),
    days: z.number().int().min(1).max(31).optional(),
  }),
  legend: z.strictObject({
    heading: z.string().trim().max(40),
    /** Codes listed, in this order; empty: every code. */
    codes: z.array(z.string().min(1).max(6)).max(60),
  }),
  statusWords: z.strictObject({
    live: word,
    resigned: word,
    contract_end: word,
    left: word,
    not_joined: word,
  }),
  provisionalText: z.string().trim().min(1).max(120),
  columns: z.array(musterColumnSchema).min(1).max(MUSTER_MAX_COLUMNS),
});
export type MusterLayout = z.infer<typeof musterLayoutSchema>;

export type MusterLayoutProblem =
  | 'daysTwice'
  | 'heading'
  | 'totalWithoutCodes'
  | 'noteWithoutField'
  | 'noteTwice'
  | 'fixedDays'
  | 'a4Dates';

export function validateMusterLayout(layout: MusterLayout): MusterLayoutProblem[] {
  const problems = new Set<MusterLayoutProblem>();
  if (layout.columns.filter((c) => c.source === 'days').length > 1) problems.add('daysTwice');
  const fields = new Set<string>();
  for (const c of layout.columns) {
    if (c.source !== 'days' && c.heading === '') problems.add('heading');
    if (c.source === 'total' && !c.codes?.length) problems.add('totalWithoutCodes');
    if (c.source === 'note') {
      if (!c.field) problems.add('noteWithoutField');
      else if (fields.has(c.field)) problems.add('noteTwice');
      else fields.add(c.field);
    }
  }
  if (layout.payrollDays.basis === 'fixed' && !layout.payrollDays.days) problems.add('fixedDays');
  // A month of dates fits across one A4 sheet only as bare day numbers.
  if (
    layout.paper === 'A4' &&
    layout.dayHeading !== 'D' &&
    layout.columns.some((c) => c.source === 'days')
  )
    problems.add('a4Dates');
  return [...problems];
}

/** Codes the layout's totals and legend name that the company's codes do not have. */
export function unknownCodes(layout: MusterLayout, known: readonly string[]): string[] {
  const have = new Set(known);
  const named = [
    ...layout.legend.codes,
    ...layout.columns.flatMap((c) => (c.codes ?? []).map((x) => x.code)),
  ];
  return [...new Set(named.filter((x) => !have.has(x)))];
}

// ---------------------------------------------------------------------------------------------
// Building the table

export interface MusterPerson {
  personId: string;
  employeeCode: string;
  name: string;
  status: MusterStatus;
  /** Only for those who joined in the cycle. */
  joinedOn: string | null;
  /** Only for those leaving. */
  lastDay: string | null;
  resignedOn: string | null;
  division: string;
  department: string;
  location: string;
  state: string;
  reportingManager: string;
  /** The day code per date of the cycle; null where the person was not employed or nothing is known yet. */
  days: (string | null)[];
  present: number;
  /** Absent days plus employed, past days with no record. */
  absentBlank: number;
  leaveWithoutPay: number;
  /** As period close computes them (exact decimals). */
  payrollDays: number;
  lopDays: number;
  payableDays: number;
  /** Thousandths of a day by leave type code. */
  opening: Record<string, number>;
  credited: Record<string, number>;
  /** Leave used from a balance: leave taken and what late arrivals took. Types with a balance. */
  taken: Record<string, number>;
  /** Days paid instead of taken that left the balance in the cycle; null: the reader may not see. */
  encashed: Record<string, number> | null;
  /** Signed: what else moved a balance, such as a year-end lapse or a manual change. */
  other: Record<string, number>;
  closing: Record<string, number>;
  /** Approved leave dated outside the days employed, in thousandths, moved to `other`. */
  outsideEmployment: number;
  notes: Record<string, string>;
}

export interface MusterData {
  entityName: string;
  from: string;
  to: string;
  dates: string[];
  provisional: boolean;
  legend: { code: string; name: string }[];
  people: MusterPerson[];
}

export type MusterKind = 'text' | 'number' | 'day';

export interface MusterDocument {
  entityName: string;
  titleLines: string[];
  documentNumber: string;
  revisionNumber: string;
  paper: MusterLayout['paper'];
  provisional: string | null;
  /** Lines saying why a figure is what it is, where someone has to act on it. */
  notes?: string[];
  parameters: { label: string; value: string }[];
  legendHeading: string;
  legend: { code: string; name: string }[];
  headings: string[];
  kinds: MusterKind[];
  rows: (string | number)[][];
  /** A row shows days paid out: the file is then only for readers who may see those. */
  paidOut?: boolean;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** A calendar date (YYYY-MM-DD) in one of the layout's formats. */
export function musterDate(
  iso: string,
  format:
    | (typeof MUSTER_DATE_FORMATS)[number]
    | (typeof MUSTER_DAY_HEADINGS)[number]
    | (typeof MUSTER_MONTH_FORMATS)[number],
): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  const month = MONTHS[Number(m) - 1]!;
  const short = month.slice(0, 3);
  switch (format) {
    case 'DD-MMM-YY':
      return `${d}-${short}-${y.slice(2)}`;
    case 'DD/MM/YYYY':
      return `${d}/${m}/${y}`;
    case 'DD-MM-YYYY':
      return `${d}-${m}-${y}`;
    case 'D MMM YYYY':
      return `${Number(d)} ${short} ${y}`;
    case 'D':
      return String(Number(d));
    case 'DD-MMM':
      return `${d}-${short}`;
    case 'DD/MM':
      return `${d}/${m}`;
    case 'MMM-YY':
      return `${short}-${y.slice(2)}`;
    case 'MMM YYYY':
      return `${short} ${y}`;
    case 'MMMM YYYY':
      return `${month} ${y}`;
  }
}

const sum = (map: Record<string, number>, types: readonly string[] | undefined): number =>
  Object.entries(map).reduce(
    (total, [code, milli]) => (!types?.length || types.includes(code) ? total + milli : total),
    0,
  ) / 1000;

const round = (n: number) => Math.round(n * 1000) / 1000;

function cellOf(
  layout: MusterLayout,
  column: MusterColumn,
  person: MusterPerson,
  serial: number,
): string | number {
  const date = (iso: string | null) => (iso ? musterDate(iso, layout.dateFormat) : '');
  switch (column.source) {
    case 'serial':
      return serial;
    case 'employee_code':
      return person.employeeCode;
    case 'name':
      return person.name;
    case 'status':
      return layout.statusWords[person.status];
    case 'join_date':
      return date(person.joinedOn);
    case 'exit_date':
      return date(person.lastDay);
    case 'resignation_date':
      return date(person.resignedOn);
    case 'division':
      return person.division;
    case 'department':
      return person.department;
    case 'location':
      return person.location;
    case 'state_location':
      return [person.state, person.location].filter(Boolean).join(' - ');
    case 'reporting_manager':
      return person.reportingManager;
    case 'leave_opening':
      return sum(person.opening, column.leaveTypes);
    case 'leave_credited':
      return sum(person.credited, column.leaveTypes);
    case 'leave_taken':
      return sum(person.taken, column.leaveTypes);
    case 'leave_encashment':
      return person.encashed ? sum(person.encashed, column.leaveTypes) : '';
    case 'leave_other':
      return sum(person.other, column.leaveTypes);
    case 'leave_closing':
      return sum(person.closing, column.leaveTypes);
    case 'present':
      return person.present;
    case 'absent_blank':
      return person.absentBlank;
    case 'leave_without_pay':
      return person.leaveWithoutPay;
    case 'payroll_days':
      return person.payrollDays;
    case 'lop_payroll':
      return person.lopDays;
    case 'payable':
      return person.payableDays;
    case 'total':
      return round(
        (column.codes ?? []).reduce(
          (total, { code, weight }) =>
            total + weight * person.days.filter((d) => d === code).length,
          0,
        ),
      );
    case 'note': {
      const value = person.notes[column.field ?? ''] ?? '';
      return value || (column.fallback === 'reporting_manager' ? person.reportingManager : '');
    }
    case 'days':
      return '';
  }
}

const TEXT_SOURCES = new Set<MusterSource>([
  'employee_code',
  'name',
  'status',
  'join_date',
  'exit_date',
  'resignation_date',
  'division',
  'department',
  'location',
  'state_location',
  'reporting_manager',
  'note',
]);

/** For each person with such leave, on a sheet that shows leave balances: what to do about it. */
function leaveOutsideNotes(layout: MusterLayout, data: MusterData): string[] {
  const other = layout.columns.find((c) => c.source === 'leave_other');
  if (!other && !layout.columns.some((c) => c.source === 'leave_taken')) return [];
  const where = other ? ` What it took from the balance is under “${other.heading}”.` : '';
  return data.people
    .filter((p) => p.outsideEmployment > 0)
    .map(
      (p) =>
        `${p.name}: approved leave dated outside the days employed is not counted as used.${where} Cancel that leave or adjust the balance.`,
    );
}

export function buildMuster(layout: MusterLayout, data: MusterData): MusterDocument {
  const headings: string[] = [];
  const kinds: MusterKind[] = [];
  for (const column of layout.columns) {
    if (column.source === 'days') {
      for (const date of data.dates) {
        headings.push(musterDate(date, layout.dayHeading));
        kinds.push('day');
      }
    } else {
      headings.push(column.heading);
      kinds.push(TEXT_SOURCES.has(column.source) ? 'text' : 'number');
    }
  }
  const rows = data.people.map((person, i) =>
    layout.columns.flatMap((column): (string | number)[] =>
      column.source === 'days'
        ? data.dates.map((_date, n) => person.days[n] ?? '')
        : [cellOf(layout, column, person, i + 1)],
    ),
  );
  const cycleDays = data.dates.length;
  const value = (source: MusterParameter): string => {
    switch (source) {
      case 'cycle_start':
      case 'attendance_start':
        return musterDate(data.from, layout.dateFormat);
      case 'attendance_end':
        return musterDate(data.to, layout.dateFormat);
      // The month a cycle is paid as is the month it ends in.
      case 'month':
        return musterDate(data.to, layout.monthFormat);
      case 'cycle_days':
        return String(cycleDays);
      case 'payroll_days':
        return String(
          layout.payrollDays.basis === 'fixed' ? (layout.payrollDays.days ?? cycleDays) : cycleDays,
        );
    }
  };
  const legend = layout.legend.codes.length
    ? layout.legend.codes.flatMap((code) => data.legend.filter((x) => x.code === code))
    : data.legend;
  return {
    entityName: data.entityName,
    titleLines: layout.titleLines,
    documentNumber: layout.documentNumber,
    revisionNumber: layout.revisionNumber,
    paper: layout.paper,
    provisional: data.provisional ? layout.provisionalText : null,
    notes: leaveOutsideNotes(layout, data),
    parameters: layout.parameters.map((p) => ({ label: p.label, value: value(p.source) })),
    legendHeading: layout.legend.heading,
    legend,
    headings,
    kinds,
    rows,
    paidOut:
      layout.columns.some((c) => c.source === 'leave_encashment') &&
      data.people.some((p) => p.encashed !== null),
  };
}
