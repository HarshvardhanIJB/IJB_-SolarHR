import { sum, toDays } from './money';

/*
 * From the stored lines of locked runs to the members of one filing. Nothing is recomputed: a member's
 * amounts are the stored lines (`pf.employee`, `esi.employer`, `pt.employee`, ...), summed over the
 * runs of the month. Arrears lines for earlier months (`arrears.<month>.pf.employee`) are never put
 * in the month's file silently: they are listed, with their amounts, next to the file.
 */

export type FilingKind = 'pf' | 'esi' | 'pt' | 'lwf';
export const FILING_KINDS: readonly FilingKind[] = ['pf', 'esi', 'pt', 'lwf'];

export interface SourceLine {
  code: string;
  section: string;
  effect: 'earning' | 'deduction' | 'employer';
  amount: bigint;
  forPeriod: string | null;
}

export interface SourcePerson {
  personId: string;
  employeeCode: string | null;
  name: string;
  runId: string;
  runKind: 'regular' | 'supplementary' | 'off_cycle';
  state: 'included' | 'held';
  /** The state the person's work location is in (professional tax and labour welfare fund). */
  workState: string | null;
  lines: SourceLine[];
  gross: bigint;
  time: { payableDays: string; lopDays: string; employedFrom: string; employedTo: string } | null;
  /** Wages the contributions were worked out on (paise), read back from the calculation sheet; null when not found. */
  wages: {
    pfWage: bigint | null;
    contributionWage: bigint | null;
    epsWage: bigint | null;
    esiWage: bigint | null;
  };
}

export interface MemberAmounts {
  pfEmployee: bigint;
  pfVoluntary: bigint;
  pfEmployerEpf: bigint;
  pfEps: bigint;
  pfEdli: bigint;
  pfAdmin: bigint;
  esiEmployee: bigint;
  esiEmployer: bigint;
  pt: bigint;
  lwfEmployee: bigint;
  lwfEmployer: bigint;
}

export interface Member {
  personId: string;
  employeeCode: string | null;
  name: string;
  runIds: string[];
  amounts: MemberAmounts;
  wages: { gross: bigint; epf: bigint; eps: bigint; edli: bigint; esi: bigint };
  payableDays: string;
  lopDays: string;
  /** The last day worked, when the person left inside the month. */
  lastWorkingDay: string | null;
}

export interface ArrearsEntry {
  personId: string;
  name: string;
  /** The month the amount belongs to (first day). */
  forPeriod: string;
  /** The statutory code, e.g. `pf.employee`. */
  code: string;
  amount: bigint;
  runId: string;
}

export type ProblemCode =
  'NO_UAN' | 'NO_ESIC' | 'WAGE_NOT_FOUND' | 'NO_WORK_STATE' | 'NO_REGISTRATION' | 'NEGATIVE_AMOUNT';

export interface Problem {
  code: ProblemCode;
  /** True when the file cannot be made until it is fixed. */
  blocking: boolean;
  personId: string | null;
  name: string | null;
  detail: string | null;
}

const ZERO_AMOUNTS: MemberAmounts = {
  pfEmployee: 0n,
  pfVoluntary: 0n,
  pfEmployerEpf: 0n,
  pfEps: 0n,
  pfEdli: 0n,
  pfAdmin: 0n,
  esiEmployee: 0n,
  esiEmployer: 0n,
  pt: 0n,
  lwfEmployee: 0n,
  lwfEmployer: 0n,
};

const CODE_FIELD: Record<string, keyof MemberAmounts> = {
  'pf.employee': 'pfEmployee',
  'pf.voluntary': 'pfVoluntary',
  'pf.employer_epf': 'pfEmployerEpf',
  'pf.eps': 'pfEps',
  'pf.edli': 'pfEdli',
  'pf.admin': 'pfAdmin',
  'esi.employee': 'esiEmployee',
  'esi.employer': 'esiEmployer',
  'pt.employee': 'pt',
  'lwf.employee': 'lwfEmployee',
  'lwf.employer': 'lwfEmployer',
};

/** The line codes that belong to each kind of filing. */
export const KIND_CODES: Record<FilingKind, readonly string[]> = {
  pf: ['pf.employee', 'pf.voluntary', 'pf.employer_epf', 'pf.eps', 'pf.edli', 'pf.admin'],
  esi: ['esi.employee', 'esi.employer'],
  pt: ['pt.employee'],
  lwf: ['lwf.employee', 'lwf.employer'],
};

const ARREARS = /^arrears\.(\d{4}-\d{2}-\d{2})\.(.+)$/;

export interface BuildInput {
  kind: FilingKind;
  stateCode: string | null;
  /** The last day of the filing's month. */
  periodTo: string;
  people: readonly SourcePerson[];
  /** The ceiling the EDLI wage is capped at, read from the PF pack at the pay date. */
  edliCeiling: bigint | null;
  /** Whether an identifier is on file on the month's last day, by person. */
  hasUan: ReadonlySet<string>;
  hasEsic: ReadonlySet<string>;
}

export interface BuildOutput {
  members: Member[];
  arrears: ArrearsEntry[];
  problems: Problem[];
}

function ownAmounts(lines: readonly SourceLine[]): MemberAmounts {
  const out = { ...ZERO_AMOUNTS };
  for (const l of lines) {
    const field = CODE_FIELD[l.code];
    if (field && l.section !== 'arrears') out[field] += l.amount;
  }
  return out;
}

function inKind(kind: FilingKind, a: MemberAmounts): boolean {
  switch (kind) {
    case 'pf':
      return (
        a.pfEmployee !== 0n ||
        a.pfVoluntary !== 0n ||
        a.pfEmployerEpf !== 0n ||
        a.pfEps !== 0n ||
        a.pfEdli !== 0n
      );
    case 'esi':
      return a.esiEmployee !== 0n || a.esiEmployer !== 0n;
    case 'pt':
      return a.pt !== 0n;
    case 'lwf':
      return a.lwfEmployee !== 0n || a.lwfEmployer !== 0n;
  }
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** People of the runs who have an amount of this kind in the month (their identifiers are checked next). */
export function kindCandidates(kind: FilingKind, people: readonly SourcePerson[]): string[] {
  return [
    ...new Set(people.filter((p) => inKind(kind, ownAmounts(p.lines))).map((p) => p.personId)),
  ];
}

/** The members of one filing (and the arrears and problems beside them). Pure: identifiers are known only as present or absent. */
export function buildMembers(input: BuildInput): BuildOutput {
  const members = new Map<string, Member>();
  const arrears: ArrearsEntry[] = [];
  const problems: Problem[] = [];
  const codes = new Set(KIND_CODES[input.kind]);
  const stateScoped = input.kind === 'pt' || input.kind === 'lwf';

  for (const p of input.people) {
    // Arrears of this kind: listed, never merged into the month's amounts.
    for (const l of p.lines) {
      const m = ARREARS.exec(l.code);
      if (
        m &&
        codes.has(m[2]!) &&
        l.amount !== 0n &&
        (!stateScoped || p.workState === input.stateCode)
      )
        arrears.push({
          personId: p.personId,
          name: p.name,
          forPeriod: m[1]!,
          code: m[2]!,
          amount: l.amount,
          runId: p.runId,
        });
    }
    const a = ownAmounts(p.lines);
    if (!inKind(input.kind, a)) continue;
    if (stateScoped) {
      if (p.workState === null) {
        problems.push({
          code: 'NO_WORK_STATE',
          blocking: true,
          personId: p.personId,
          name: p.name,
          detail: null,
        });
        continue;
      }
      if (p.workState !== input.stateCode) continue;
    }
    const wages = {
      gross: p.gross,
      epf: p.wages.contributionWage ?? 0n,
      eps: a.pfEps !== 0n ? (p.wages.epsWage ?? 0n) : 0n,
      edli:
        a.pfEdli !== 0n && p.wages.pfWage !== null && input.edliCeiling !== null
          ? min(p.wages.pfWage, input.edliCeiling)
          : 0n,
      esi: p.wages.esiWage ?? 0n,
    };
    if (input.kind === 'pf' && p.wages.contributionWage === null)
      problems.push({
        code: 'WAGE_NOT_FOUND',
        blocking: true,
        personId: p.personId,
        name: p.name,
        detail: 'pf',
      });
    if (input.kind === 'pf' && a.pfEps !== 0n && p.wages.epsWage === null)
      problems.push({
        code: 'WAGE_NOT_FOUND',
        blocking: true,
        personId: p.personId,
        name: p.name,
        detail: 'eps',
      });
    if (
      input.kind === 'pf' &&
      a.pfEdli !== 0n &&
      (p.wages.pfWage === null || input.edliCeiling === null)
    )
      problems.push({
        code: 'WAGE_NOT_FOUND',
        blocking: true,
        personId: p.personId,
        name: p.name,
        detail: 'edli',
      });
    if (input.kind === 'esi' && p.wages.esiWage === null)
      problems.push({
        code: 'WAGE_NOT_FOUND',
        blocking: true,
        personId: p.personId,
        name: p.name,
        detail: 'esi',
      });
    const earlier = members.get(p.personId);
    if (earlier) {
      // Another run of the same month (a supplementary or off-cycle run): amounts and wages add up.
      for (const key of Object.keys(earlier.amounts) as (keyof MemberAmounts)[])
        earlier.amounts[key] += a[key];
      earlier.wages.gross += wages.gross;
      earlier.wages.epf += wages.epf;
      earlier.wages.eps += wages.eps;
      earlier.wages.edli += wages.edli;
      earlier.wages.esi += wages.esi;
      earlier.runIds.push(p.runId);
      continue;
    }
    members.set(p.personId, {
      personId: p.personId,
      employeeCode: p.employeeCode,
      name: p.name,
      runIds: [p.runId],
      amounts: a,
      wages,
      payableDays: p.time?.payableDays ?? '0',
      lopDays: p.time?.lopDays ?? '0',
      lastWorkingDay: p.time && p.time.employedTo < input.periodTo ? p.time.employedTo : null,
    });
  }

  const list = [...members.values()].sort((x, y) =>
    x.name < y.name ? -1 : x.name > y.name ? 1 : x.personId < y.personId ? -1 : 1,
  );
  for (const m of list) {
    for (const [key, value] of Object.entries(m.amounts))
      if (value < 0n)
        problems.push({
          code: 'NEGATIVE_AMOUNT',
          blocking: true,
          personId: m.personId,
          name: m.name,
          detail: key,
        });
    if (input.kind === 'pf' && !input.hasUan.has(m.personId))
      problems.push({
        code: 'NO_UAN',
        blocking: true,
        personId: m.personId,
        name: m.name,
        detail: null,
      });
    if (input.kind === 'esi' && !input.hasEsic.has(m.personId))
      problems.push({
        code: 'NO_ESIC',
        blocking: true,
        personId: m.personId,
        name: m.name,
        detail: null,
      });
  }
  return { members: list, arrears, problems };
}

export interface FilingTotals {
  members: number;
  grossWages: bigint;
  epfWages: bigint;
  epsWages: bigint;
  edliWages: bigint;
  pfEmployee: bigint;
  pfVoluntary: bigint;
  pfEmployerEpf: bigint;
  pfEps: bigint;
  pfEdli: bigint;
  /** The members' admin shares. */
  pfAdminShares: bigint;
  /** Establishment admin charges of the runs (the shares plus any top-up to the minimum). */
  pfAdminCharges: bigint;
  esiWages: bigint;
  esiEmployee: bigint;
  esiEmployer: bigint;
  pt: bigint;
  ptWages: bigint;
  lwfEmployee: bigint;
  lwfEmployer: bigint;
}

export function totalsOf(
  kind: FilingKind,
  members: readonly Member[],
  establishments: { adminCharges: bigint }[] = [],
): FilingTotals {
  const add = (pick: (m: Member) => bigint) => sum(members.map(pick));
  const wagesOnly = kind === 'esi' || kind === 'pt' || kind === 'pf';
  void wagesOnly;
  return {
    members: members.length,
    grossWages: add((m) => m.wages.gross),
    epfWages: add((m) => m.wages.epf),
    epsWages: add((m) => m.wages.eps),
    edliWages: add((m) => m.wages.edli),
    pfEmployee: add((m) => m.amounts.pfEmployee),
    pfVoluntary: add((m) => m.amounts.pfVoluntary),
    pfEmployerEpf: add((m) => m.amounts.pfEmployerEpf),
    pfEps: add((m) => m.amounts.pfEps),
    pfEdli: add((m) => m.amounts.pfEdli),
    pfAdminShares: add((m) => m.amounts.pfAdmin),
    pfAdminCharges: kind === 'pf' ? sum(establishments.map((e) => e.adminCharges)) : 0n,
    esiWages: add((m) => m.wages.esi),
    esiEmployee: add((m) => m.amounts.esiEmployee),
    esiEmployer: add((m) => m.amounts.esiEmployer),
    pt: add((m) => m.amounts.pt),
    ptWages: add((m) => m.wages.gross),
    lwfEmployee: add((m) => m.amounts.lwfEmployee),
    lwfEmployer: add((m) => m.amounts.lwfEmployer),
  };
}

/** What the challan (the payment) is for: the total due for the kind, in paise. */
export function amountDue(kind: FilingKind, t: FilingTotals): bigint {
  switch (kind) {
    case 'pf':
      return t.pfEmployee + t.pfVoluntary + t.pfEmployerEpf + t.pfEps + t.pfEdli + t.pfAdminCharges;
    case 'esi':
      return t.esiEmployee + t.esiEmployer;
    case 'pt':
      return t.pt;
    case 'lwf':
      return t.lwfEmployee + t.lwfEmployer;
  }
}

/** Whole days for the days columns of a file, using a layout's rounding rule. */
export const daysCell = toDays;
