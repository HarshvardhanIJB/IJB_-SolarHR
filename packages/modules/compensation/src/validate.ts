import type { StructureComponentSnapshot } from '@solarhr/db';
import {
  computeEmployee,
  type EmployeeInput,
  type EmployeeResult,
  type Issue,
  type StatutorySettings,
} from '@solarhr/payroll';
import {
  checkComponents,
  type FormulaDiagnostic,
  type Resolution,
  type RuleBook,
  type Scope,
} from '@solarhr/rules';
import { COUNTRY } from './packs';
import { PREVIEW_POLICY, SAMPLE_STATUTORY } from './preview';
import {
  COMPONENT_CODE,
  engineVariables,
  structureVariables,
  toDefinitions,
  toSalaryVersion,
} from './structure-model';

/*
 * The wage-rule validator (CMP-06) and the worked breakdown (CMP-02). Both run the payroll engine
 * on a sample employee, so what the designer shows is exactly what a payroll run would compute.
 *
 * A structure is checked on every regime that is in force during its life (the old Acts and the
 * new Codes), under every rule scope asked for, at every sample pay level: the bands of the grades
 * it serves (minimum, middle, maximum) and any levels the designer adds. The definition and the
 * threshold are read from the `wages_definition` pack of the regime in force: under the Code the
 * pack adds back the part of the excluded allowances that exceeds its share of all pay (that part
 * is "wages" for PF, ESI and the rest), so a structure whose excluded allowances exceed the share
 * is refused, with the components and the amount over. Nothing statutory is written here.
 *
 * The engine's other issues (for example a missing minimum-wage order) are returned as they are
 * and never decide validity.
 */

export interface ServedGrade {
  code: string;
  /** Annual band in paise; null when the grade has no band in force. */
  band: { minPaise: bigint; maxPaise: bigint } | null;
}

export interface ValidateInput {
  components: readonly StructureComponentSnapshot[];
  effectiveFrom: string;
  effectiveTo: string | null;
  grades: readonly ServedGrade[];
  /** Sample annual pay levels in paise, besides the band levels. */
  levels?: readonly bigint[];
  /** Rule scopes to check under (default: the country alone). */
  states?: readonly (string | null)[];
}

export interface ReportDiagnostic {
  code: string;
  message: string;
  component: string | null;
  part: 'formula' | 'eligibility' | null;
  line: number;
  column: number;
  params: Record<string, string | number>;
}

export interface FindingComponent {
  code: string;
  label: string;
  category: string;
  amountPaise: bigint;
}

/** One way a structure breaks the wage rule, at one regime, scope and pay level. */
export interface WageFinding {
  regime: string | null;
  date: string;
  state: string | null;
  gradeCode: string | null;
  annualPayPaise: bigint;
  /** The excluded pay above the allowed share: the amount the rule adds back to wages. */
  excessPaise: bigint;
  excludedTotalPaise: bigint;
  totalRemunerationPaise: bigint;
  /** Allowed share of all pay for the excluded allowances, as a percent string from the pack. */
  capSharePercent: string | null;
  components: FindingComponent[];
}

export interface CheckedPoint {
  regime: string | null;
  date: string;
  state: string | null;
  gradeCode: string | null;
  annualPayPaise: bigint;
  addBackPaise: bigint;
  ok: boolean;
}

export type ReportWarningCode =
  | 'NO_WAGE_DEFINITION'
  | 'NO_BAND'
  | 'NO_LEVELS'
  | 'NO_PAID_COMPONENT'
  | 'ENGINE_ISSUE';

export interface ReportWarning {
  code: ReportWarningCode;
  params: Record<string, string>;
}

export interface StructureReport {
  /** True when nothing blocks submission. */
  ok: boolean;
  diagnostics: ReportDiagnostic[];
  /** The engine could not evaluate the structure (formula, category or type problem). */
  engineProblems: { code: string; params: Record<string, string> }[];
  findings: WageFinding[];
  checked: CheckedPoint[];
  warnings: ReportWarning[];
}

const STRUCTURE_BLOCKING = new Set([
  'STRUCTURE_INVALID',
  'STRUCTURE_EVALUATION_FAILED',
  'UNKNOWN_WAGE_CATEGORY',
]);

/** Wage categories the wage-definition pack takes (variables of `wages_definition.bases`). */
export function wageCategories(book: RuleBook): string[] {
  const pack = book.pack('wages_definition');
  const bases = pack.fields.find((f) => f.name === 'bases');
  return bases && bases.kind === 'components' ? bases.variables.map((v) => v.name) : [];
}

function toDiagnostic(d: FormulaDiagnostic): ReportDiagnostic {
  return {
    code: d.code,
    message: d.message,
    component: d.component ?? null,
    part: d.part ?? null,
    line: d.line,
    column: d.column,
    params: { ...d.params },
  };
}

/** Formula and structure problems found without running anything: syntax, cycles, names, types. */
export function checkStructureFormulas(
  book: RuleBook,
  components: readonly StructureComponentSnapshot[],
  asOf: string,
): ReportDiagnostic[] {
  const out: ReportDiagnostic[] = [];
  const seen = new Set<string>();
  const categories = new Set(wageCategories(book));
  for (const c of components) {
    if (!COMPONENT_CODE.test(c.code)) {
      out.push({
        code: 'INVALID_CODE',
        message: `"${c.code}" is not a valid component code.`,
        component: c.code,
        part: null,
        line: 1,
        column: 1,
        params: { code: c.code },
      });
    }
    if (seen.has(c.code)) {
      out.push({
        code: 'DUPLICATE_NAME',
        message: `Component "${c.code}" is used twice.`,
        component: c.code,
        part: null,
        line: 1,
        column: 1,
        params: { name: c.code },
      });
    }
    seen.add(c.code);
    if (c.paid && categories.size > 0 && !categories.has(c.category)) {
      out.push({
        code: 'UNKNOWN_CATEGORY',
        message: `"${c.category}" is not a pay category of the wage definition.`,
        component: c.code,
        part: null,
        line: 1,
        column: 1,
        params: { category: c.category },
      });
    }
  }
  if (components.length === 0) return out;
  const result = checkComponents(toDefinitions(components), book.formulaEnv(structureVariables));
  if (!result.ok) out.push(...result.diagnostics.map(toDiagnostic));
  return out;
}

const pad = (n: number) => String(n).padStart(2, '0');
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The calendar month (period) a date falls in, paid on its last day. */
export function monthOf(date: string): { from: string; to: string; payDate: string } {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const to = `${year}-${pad(month)}-${pad(daysInMonth(year, month))}`;
  return { from: `${year}-${pad(month)}-01`, to, payDate: to };
}

/** The first day of a month on or after `date`. */
function firstOfMonthFrom(date: string): string {
  if (date.endsWith('-01')) return date;
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  return month === 12 ? `${year + 1}-01-01` : `${year}-${pad(month + 1)}-01`;
}

export interface SampleInput {
  book: RuleBook;
  components: readonly StructureComponentSnapshot[];
  annualPaise: bigint;
  gradeCode: string;
  /** Any date inside the month to compute. */
  date: string;
  state?: string | null;
  statutory?: StatutorySettings;
}

/** The payroll engine's input for a sample employee on a structure (one full month). */
export function sampleEmployeeInput(sample: Omit<SampleInput, 'book'>): EmployeeInput {
  const period = monthOf(sample.date);
  const scope: Scope = {
    country: COUNTRY,
    ...(sample.state ? { state: sample.state } : {}),
    grade: sample.gradeCode,
  };
  return {
    employeeId: 'SAMPLE',
    period,
    scope,
    employment: { joiningDate: period.from },
    salary: [
      toSalaryVersion({
        effectiveFrom: period.from,
        components: sample.components,
        annualPaise: sample.annualPaise,
        gradeCode: sample.gradeCode,
      }),
    ],
    statutory: sample.statutory ?? SAMPLE_STATUTORY,
    time: { lopDays: '0' },
    oneOffEarnings: [],
    deductions: [],
    carryForwards: [],
    tax: {
      regime: 'new',
      ageBand: 'below_60',
      resident: true,
      ytdTaxableSalary: 0n,
      ytdTds: 0n,
    },
    ytd: { professionalTax: 0n, ptBasisGrossBefore: 0n },
    policy: PREVIEW_POLICY,
    history: [],
  };
}

/** Runs the payroll engine for a sample employee. */
export function computeSample(sample: SampleInput): EmployeeResult {
  const { book, ...rest } = sample;
  return computeEmployee(book, sampleEmployeeInput(rest));
}

function excludedCategories(resolution: Resolution, categories: readonly string[]): Set<string> {
  const defs = resolution.components('bases').components;
  const total = defs.find((c) => c.name === 'excluded_total');
  const words = total?.formula.match(/[a-z_][a-z0-9_]*/g) ?? [];
  return new Set(words.filter((w) => categories.includes(w)));
}

/** Distinct (regime, date) checkpoints during the structure's life for one rule scope. */
function checkpoints(
  book: RuleBook,
  scope: Scope,
  from: string,
  to: string,
): { regime: string | null; date: string; versionId: string }[] {
  const segments = book.resolvePeriod('wages_definition', { from, to, scope }, { allowGaps: true });
  const seen = new Set<string>();
  const out: { regime: string | null; date: string; versionId: string }[] = [];
  for (const segment of segments) {
    if (!segment.resolution) continue;
    const key = segment.resolution.versionIds.join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    // A month wholly inside the segment, so no mid-month apportioning blurs the result.
    const start = firstOfMonthFrom(segment.from);
    out.push({
      regime: segment.resolution.regime ?? null,
      date: start <= segment.to ? start : segment.from,
      versionId: segment.resolution.versionId,
    });
  }
  return out;
}

/** Sample levels of a grade: the band's minimum, middle and maximum. */
export function bandLevels(band: { minPaise: bigint; maxPaise: bigint }): bigint[] {
  return [...new Set([band.minPaise, (band.minPaise + band.maxPaise) / 2n, band.maxPaise])];
}

const OPEN_END = '2099-12-31';

/** The full check of a structure (see the file comment). */
export function validateStructure(book: RuleBook, input: ValidateInput): StructureReport {
  const report: StructureReport = {
    ok: true,
    diagnostics: checkStructureFormulas(book, input.components, input.effectiveFrom),
    engineProblems: [],
    findings: [],
    checked: [],
    warnings: [],
  };
  if (!input.components.some((c) => c.paid)) {
    report.warnings.push({ code: 'NO_PAID_COMPONENT', params: {} });
    report.ok = false;
  }
  if (report.diagnostics.length > 0) {
    report.ok = false;
    return report;
  }

  const categories = wageCategories(book);
  const points: { gradeCode: string; level: bigint }[] = [];
  for (const grade of input.grades) {
    if (!grade.band) report.warnings.push({ code: 'NO_BAND', params: { grade: grade.code } });
    const levels = [...(grade.band ? bandLevels(grade.band) : []), ...(input.levels ?? [])];
    for (const level of new Set(levels)) points.push({ gradeCode: grade.code, level });
  }
  if (input.grades.length === 0) {
    for (const level of new Set(input.levels ?? []))
      points.push({ gradeCode: '', level });
  }
  if (points.length === 0) {
    report.warnings.push({ code: 'NO_LEVELS', params: {} });
    report.ok = false;
    return report;
  }

  const states = input.states && input.states.length > 0 ? input.states : [null];
  const end = input.effectiveTo ?? OPEN_END;
  const engineSeen = new Set<string>();
  for (const state of states) {
    const scope: Scope = { country: COUNTRY, ...(state ? { state } : {}) };
    const marks = checkpoints(book, scope, input.effectiveFrom, end);
    if (marks.length === 0) {
      report.warnings.push({
        code: 'NO_WAGE_DEFINITION',
        params: { from: input.effectiveFrom, state: state ?? '' },
      });
      continue;
    }
    for (const mark of marks) {
      for (const point of points) {
        const result = computeSample({
          book,
          components: input.components,
          annualPaise: point.level,
          gradeCode: point.gradeCode,
          date: mark.date,
          state,
        });
        for (const issue of result.issues as readonly Issue[]) {
          const key = `${issue.code}|${JSON.stringify(issue.params)}`;
          if (STRUCTURE_BLOCKING.has(issue.code)) {
            if (!engineSeen.has(key)) {
              engineSeen.add(key);
              report.engineProblems.push({ code: issue.code, params: { ...issue.params } });
            }
          } else if (!engineSeen.has(key)) {
            engineSeen.add(key);
            report.warnings.push({
              code: 'ENGINE_ISSUE',
              params: { issue: issue.code, ...issue.params },
            });
          }
        }
        const bases = result.facts.wageBases;
        if (!bases) continue;
        const addBack = bases.add_back ?? 0n;
        report.checked.push({
          regime: mark.regime,
          date: mark.date,
          state,
          gradeCode: point.gradeCode || null,
          annualPayPaise: point.level,
          addBackPaise: addBack,
          ok: addBack === 0n,
        });
        if (addBack > 0n) {
          const resolution = book.resolve('wages_definition', { date: mark.date, scope });
          const excluded = excludedCategories(resolution, categories);
          const cap = (() => {
            try {
              const f = resolution.field('exclusion_cap_share');
              return f.kind === 'rate' ? f.percent : null;
            } catch {
              return null;
            }
          })();
          const lines = new Map(result.lines.map((l) => [l.code, l.amount]));
          report.findings.push({
            regime: mark.regime,
            date: mark.date,
            state,
            gradeCode: point.gradeCode || null,
            annualPayPaise: point.level,
            excessPaise: addBack,
            excludedTotalPaise: bases.excluded_total ?? 0n,
            totalRemunerationPaise: bases.total_remuneration ?? 0n,
            capSharePercent: cap,
            components: input.components
              .filter((c) => c.paid && excluded.has(c.category))
              .map((c) => ({
                code: c.code,
                label: c.label,
                category: c.category,
                amountPaise: lines.get(`earning.${c.code}`) ?? 0n,
              }))
              .sort((a, b) => (a.amountPaise < b.amountPaise ? 1 : -1)),
          });
        }
      }
    }
  }
  if (report.engineProblems.length > 0 || report.findings.length > 0) report.ok = false;
  return report;
}

/** Single-pay check used when assigning pay: the same rule at one amount, one grade, one state. */
export function validateAtPay(
  book: RuleBook,
  input: {
    components: readonly StructureComponentSnapshot[];
    effectiveFrom: string;
    annualPaise: bigint;
    gradeCode: string;
    state: string | null;
  },
): StructureReport {
  const report = validateStructure(book, {
    components: input.components,
    effectiveFrom: input.effectiveFrom,
    effectiveTo: null,
    grades: [{ code: input.gradeCode, band: null }],
    levels: [input.annualPaise],
    states: [input.state],
  });
  report.warnings = report.warnings.filter((w) => w.code !== 'NO_BAND');
  return report;
}

export { engineVariables };
