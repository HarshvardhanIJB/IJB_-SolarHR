import type { StructureComponentSnapshot } from '@solarhr/db';
import { getFieldCipher, type ScopedSession } from '@solarhr/core';
import {
  bandPosition,
  defaultStructureFor,
  gradePolicy,
  listAssignmentRows,
  policyBook,
  previewBreakdown,
  salaryBand,
  validateAtPay,
  type BandPosition,
  type PreviewView,
} from '@solarhr/module-compensation';
import {
  classifyBand,
  classifyBudget,
  exceptionFlags,
  type ExceptionFlags,
  type PaiseRange,
  type RangeState,
} from './state';
import {
  entityState,
  locationById,
  trustedSession,
  type ApplicationFacts,
  type LocationOption,
  type SeatFacts,
} from './context';
import { BREAKDOWN_PURPOSE } from './permissions';

/*
 * The checks of a salary proposal. Nothing here is a second calculation: the breakdown is the
 * compensation module's (the payroll engine, with the designer's preview policy), the band and the
 * grade terms are read from the rule packs on the joining date, and the wage rule is the
 * validator's check at this one pay. The module reads policy with its own authority after its
 * caller's permission check; nothing returned holds more than the maker typed.
 */

export interface WageProblem {
  /** `WAGE_ADD_BACK` (allowances above the allowed share), `UNCHECKED`, `ENGINE`, `STRUCTURE`. */
  code: 'WAGE_ADD_BACK' | 'UNCHECKED' | 'ENGINE' | 'STRUCTURE';
  /** Names and policy words only: component labels, regime, the cap share; never an amount. */
  params: Record<string, string>;
}

export interface WageResult {
  ok: boolean;
  problems: WageProblem[];
  regime: string | null;
}

export interface StructureUse {
  structureId: string;
  versionId: string;
  versionNo: number;
  code: string;
  name: string;
  components: StructureComponentSnapshot[];
}

export interface Evaluation {
  seat: SeatFacts;
  structure: StructureUse | null;
  workState: string | null;
  location: LocationOption | null;
  breakdown: PreviewView | null;
  band: PaiseRange | null;
  bandPlace: BandPosition | null;
  bandState: RangeState;
  budget: PaiseRange | null;
  budgetState: RangeState;
  flags: ExceptionFlags;
  wage: WageResult;
  terms: { probationMonths: number | null; noticeDays: number | null };
}

const toInt = (text: string | null): number | null => {
  if (text === null) return null;
  const n = Number.parseInt(text, 10);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** The structure a grade uses on a date: the default map's version in force. */
export async function structureFor(
  s: ScopedSession,
  seat: SeatFacts,
  joiningDate: string,
): Promise<StructureUse | null> {
  const def = await defaultStructureFor(trustedSession(s), seat.gradeId, joiningDate);
  if (!def?.version) return null;
  return {
    structureId: def.structureId,
    versionId: def.version.id,
    versionNo: def.version.versionNo,
    code: def.code,
    name: def.name,
    components: def.version.components,
  };
}

/** Evaluates a proposal as of its joining date. `structure` may be passed to pin a stored version. */
export async function evaluateProposal(
  s: ScopedSession,
  input: {
    application: ApplicationFacts;
    seat: SeatFacts;
    annualPayPaise: bigint;
    joiningDate: string;
    locationId: string | null;
    structure?: StructureUse | null;
  },
): Promise<Evaluation> {
  const trusted = trustedSession(s);
  const orgId = s.actor.orgId;
  const { seat, application, joiningDate, annualPayPaise } = input;
  const location = await locationById(s.tx, orgId, input.locationId);
  const workState =
    location?.stateCode ??
    (await entityState(s.tx, orgId, application.legalEntityId ?? seat.legalEntityId));
  const book = await policyBook(trusted);
  const structure =
    input.structure === undefined ? await structureFor(s, seat, joiningDate) : input.structure;

  const band = salaryBand(book, seat.gradeCode, joiningDate);
  const bandRange: PaiseRange | null = band
    ? { minPaise: band.minPaise, maxPaise: band.maxPaise }
    : null;
  const bandPlace = band ? bandPosition(band, annualPayPaise) : null;
  const bandState = classifyBand(annualPayPaise, bandRange);
  const budgetState = classifyBudget(annualPayPaise, application.budget);
  const policy = gradePolicy(book, seat.gradeCode, joiningDate);

  let breakdown: PreviewView | null = null;
  let wage: WageResult = { ok: false, problems: [{ code: 'STRUCTURE', params: {} }], regime: null };
  if (structure) {
    breakdown = await previewBreakdown(trusted, {
      components: structure.components.map((c) => ({
        code: c.code,
        revision: c.revision,
        label: c.label,
        category: c.category,
        formula: c.formula,
        eligibility: c.eligibility ?? null,
        paid: c.paid,
        taxable: c.taxable,
        prorate: c.prorate,
      })),
      annualPay: annualPayPaise.toString(),
      gradeCode: seat.gradeCode,
      date: joiningDate,
      state: workState && /^[A-Z]{2,3}$/.test(workState) ? workState : null,
    });
    const report = validateAtPay(book, {
      components: structure.components,
      effectiveFrom: joiningDate,
      annualPaise: annualPayPaise,
      gradeCode: seat.gradeCode,
      state: workState,
    });
    const problems: WageProblem[] = [];
    for (const f of report.findings) {
      problems.push({
        code: 'WAGE_ADD_BACK',
        params: {
          regime: f.regime ?? '',
          capSharePercent: f.capSharePercent ?? '',
          components: f.components.map((c) => c.label).join(', '),
        },
      });
    }
    for (const u of report.unchecked) {
      problems.push({ code: 'UNCHECKED', params: { reason: u.reason } });
    }
    for (const e of report.engineProblems) {
      problems.push({ code: 'ENGINE', params: { issue: e.code } });
    }
    for (const d of report.diagnostics) {
      problems.push({ code: 'STRUCTURE', params: { issue: d.code, component: d.component ?? '' } });
    }
    wage = {
      ok: report.ok,
      problems: dedupe(problems),
      regime: breakdown.regime,
    };
  }

  return {
    seat,
    structure,
    workState,
    location,
    breakdown,
    band: bandRange,
    bandPlace,
    bandState,
    budget: application.budget,
    budgetState,
    flags: exceptionFlags({ bandState, budgetState }),
    wage,
    terms: { probationMonths: toInt(policy.probationMonths), noticeDays: toInt(policy.noticeDays) },
  };
}

function dedupe(list: WageProblem[]): WageProblem[] {
  const seen = new Set<string>();
  return list.filter((p) => {
    const key = `${p.code}|${JSON.stringify(p.params)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ----------------------------------------------------------------------------- sealed breakdown

/** What is kept with a version: the worked lines (amounts as paise text), without the engine's explain text. */
export interface StoredBreakdown {
  date: string;
  regime: string | null;
  lines: {
    code: string;
    label: string;
    section: string;
    effect: 'earning' | 'deduction' | 'employer';
    amount: string;
  }[];
  totals: { gross: string; deductions: string; net: string; employer: string; cost: string };
  issues: { code: string; severity: 'warning' | 'blocking' }[];
}

export function toStored(view: PreviewView): StoredBreakdown {
  return {
    date: view.date,
    regime: view.regime,
    lines: view.lines.map((l) => ({
      code: l.code,
      label: l.label,
      section: l.section,
      effect: l.effect,
      amount: l.amount,
    })),
    totals: { ...view.totals },
    issues: view.issues.map((i) => ({ code: i.code, severity: i.severity })),
  };
}

export async function sealBreakdown(orgId: string, stored: StoredBreakdown): Promise<string> {
  return getFieldCipher().encrypt(JSON.stringify(stored), { orgId, purpose: BREAKDOWN_PURPOSE });
}

export async function openBreakdown(orgId: string, envelope: string): Promise<StoredBreakdown> {
  return JSON.parse(
    await getFieldCipher().decrypt(envelope, { orgId, purpose: BREAKDOWN_PURPOSE }),
  ) as StoredBreakdown;
}

// -------------------------------------------------------------------------------- comparison

export interface PeerComparison {
  gradeCode: string;
  /** People in the grade with pay in force. */
  total: number;
  /** Counts of people in each fifth of the band, lowest first. */
  byFifth: [number, number, number, number, number];
  below: number;
  above: number;
  /** The fifth (1-5) the proposal would sit in, null outside the band or without a band. */
  proposalFifth: number | null;
}

/**
 * Where a proposal sits among the people already in the grade, as counts per band fifth. No
 * individual amount or name leaves this function. The caller has checked `compensation.pay.read`.
 */
export async function comparePeers(
  s: ScopedSession,
  gradeCode: string,
  proposal: BandPosition | null,
): Promise<PeerComparison> {
  const rows = await listAssignmentRows(trustedSession(s));
  const byFifth: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  let below = 0;
  let above = 0;
  let total = 0;
  for (const row of rows) {
    if (row.gradeCode !== gradeCode || !row.current?.place) continue;
    total += 1;
    const place = row.current.place;
    if (place.state === 'below') below += 1;
    else if (place.state === 'above') above += 1;
    else if (place.fifth) byFifth[place.fifth - 1] = (byFifth[place.fifth - 1] ?? 0) + 1;
  }
  const proposalFifth =
    proposal && proposal.state === 'within'
      ? Math.min(5, Math.floor(proposal.basisPoints / 2000) + 1)
      : null;
  return { gradeCode, total, byFifth, below, above, proposalFifth };
}

/** The change from the stated current pay to the proposal, in basis points (integer arithmetic). */
export function changeBasisPoints(current: bigint | null, proposal: bigint): number | null {
  if (current === null || current <= 0n) return null;
  return Number(((proposal - current) * 10_000n) / current);
}
