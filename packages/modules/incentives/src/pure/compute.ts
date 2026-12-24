import { addDays, daysInclusive } from './dates';
import { BPS, divRound, mulDiv, splitByBps, type Rounding } from './money';
import type {
  Cycle,
  CycleInput,
  CycleResult,
  Eligibility,
  InputFact,
  PersonFacts,
  PersonResult,
  SchemeTerms,
  SeatSegment,
  Step,
} from './types';

/*
 * The computation of one cycle of one scheme. Pure and repeatable: the same terms, cycle, people and
 * inputs give the same paise, whatever the order they arrive in. Every amount carries the steps that
 * made it, as codes and parameters the screens turn into words.
 */

const str = (v: bigint | number | string): string => String(v);
const byId = (a: { personId: string }, b: { personId: string }) =>
  a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0;

export function seatOn(person: PersonFacts, day: string): SeatSegment | null {
  return person.segments.find((s) => s.from <= day && day <= s.to) ?? null;
}

/** Whether a seat (and the person's code) is within who the scheme is for. */
export function seatEligible(e: Eligibility, seat: SeatSegment, code: string): boolean {
  const criteria: boolean[] = [];
  if (e.departments.length > 0) criteria.push(e.departments.includes(seat.department));
  if (e.grades.length > 0) criteria.push(e.grades.includes(seat.grade));
  if (e.designations.length > 0) criteria.push(e.designations.includes(seat.designation));
  const byCriteria = criteria.length > 0 ? criteria.every(Boolean) : e.people.length === 0;
  return byCriteria || e.people.includes(code);
}

/** Employed in a seat on the day, the seat within the scheme, and not on notice unless the scheme allows it. */
export function eligibleOn(terms: SchemeTerms, person: PersonFacts, day: string): boolean {
  const seat = seatOn(person, day);
  if (!seat) return false;
  if (!terms.noticeEligible && person.noticeFrom !== null && day >= person.noticeFrom) return false;
  return seatEligible(terms.eligibility, seat, person.employeeCode);
}

export function eligibleDayCount(terms: SchemeTerms, cycle: Cycle, person: PersonFacts): number {
  let n = 0;
  for (let i = 0; i < cycle.days; i += 1)
    if (eligibleOn(terms, person, addDays(cycle.from, i))) n += 1;
  return n;
}

/** The value of one measure for a person: their own inputs and their team's. */
function measureTotal(inputs: readonly InputFact[], key: string, person: PersonFacts): bigint {
  let total = 0n;
  for (const i of inputs) {
    if (i.measureKey !== key) continue;
    if (i.personId === person.personId) total += i.valueMilli;
    else if (i.personId === null && i.team !== null && i.team === person.team)
      total += i.valueMilli;
  }
  return total;
}

interface Allocation {
  personId: string;
  ref: string;
  on: string;
  amount: bigint;
  late: boolean;
  steps: Step[];
}

function dealAllocations(terms: SchemeTerms, inputs: readonly InputFact[]): Allocation[] {
  const deal = terms.deal!;
  const out: Allocation[] = [];
  for (const i of inputs) {
    if (i.measureKey !== terms.measureKey) continue;
    const parts = i.shares.filter((s) => s.bps !== undefined);
    if (parts.reduce((n, s) => n + (s.bps ?? 0), 0) !== 10_000) continue;
    const pool =
      deal.basis === 'fixed'
        ? deal.amountPaise
        : mulDiv(i.valueMilli / 10n, deal.shareBps, BPS, terms.rounding);
    const split = splitByBps(
      pool,
      parts.map((s) => ({ id: s.personId, bps: s.bps! })),
    );
    for (const [personId, amount] of split) {
      const bps = parts.find((s) => s.personId === personId)!.bps!;
      out.push({
        personId,
        ref: i.ref,
        on: i.occurredOn,
        amount,
        late: i.late,
        steps: [
          {
            code: 'deal.mine',
            params: { ref: i.ref, on: i.occurredOn, shareBps: str(bps), amountPaise: str(amount) },
          },
        ],
      });
    }
  }
  return out;
}

function milestoneAllocations(terms: SchemeTerms, inputs: readonly InputFact[]): Allocation[] {
  const m = terms.milestone!;
  const out: Allocation[] = [];
  for (const i of inputs) {
    if (i.measureKey !== terms.measureKey) continue;
    const rolePools = splitByBps(
      m.amountPaise,
      m.roleShares.map((r) => ({ id: r.role, bps: r.bps })),
    );
    for (const [role, pool] of rolePools) {
      const holders = [
        ...new Set(i.shares.filter((s) => s.role === role).map((s) => s.personId)),
      ].sort();
      if (holders.length === 0) continue;
      const each = pool / BigInt(holders.length);
      const extra = Number(pool - each * BigInt(holders.length));
      holders.forEach((personId, idx) => {
        const amount = each + (idx < extra ? 1n : 0n);
        out.push({
          personId,
          ref: i.ref,
          on: i.occurredOn,
          amount,
          late: i.late,
          steps: [
            {
              code: 'milestone.mine',
              params: { ref: i.ref, on: i.occurredOn, role, amountPaise: str(amount) },
            },
          ],
        });
      });
    }
  }
  return out;
}

function referralAllocations(terms: SchemeTerms, inputs: readonly InputFact[]): Allocation[] {
  const r = terms.referral!;
  const out: Allocation[] = [];
  for (const i of inputs) {
    if (i.measureKey !== terms.measureKey || i.personId === null) continue;
    const done = i.valueMilli / 1000n;
    const reached = done >= r.days;
    out.push({
      personId: i.personId,
      ref: i.ref,
      on: i.occurredOn,
      amount: reached ? r.amountPaise : 0n,
      late: i.late,
      steps: [
        {
          code: reached ? 'referral.done' : 'referral.notYet',
          params: {
            ref: i.ref,
            on: i.occurredOn,
            days: str(done),
            requiredDays: str(r.days),
            amountPaise: str(reached ? r.amountPaise : 0n),
          },
        },
      ],
    });
  }
  return out;
}

function scaler(terms: SchemeTerms, cycle: Cycle): (amount: bigint) => bigint {
  const short = terms.shortCycle === 'prorate' && cycle.days < cycle.naturalDays;
  return (amount) =>
    short ? mulDiv(amount, BigInt(cycle.days), BigInt(cycle.naturalDays), terms.rounding) : amount;
}

/** The most one person earns in this cycle under the terms, scaled for a cycle cut short; 0 means no cap. */
export function cycleCapPaise(terms: SchemeTerms, cycle: Cycle): bigint {
  return terms.capPerCyclePaise > 0n ? scaler(terms, cycle)(terms.capPerCyclePaise) : 0n;
}

function targetRaw(
  terms: SchemeTerms,
  cycle: Cycle,
  person: PersonFacts,
  inputs: readonly InputFact[],
  steps: Step[],
): bigint {
  const t = terms.target!;
  const scale = scaler(terms, cycle);
  const actual = measureTotal(inputs, terms.measureKey, person);
  steps.push({
    code: 'measure.actual',
    params: { measure: terms.measureKey, valueMilli: str(actual) },
  });
  let target = measureTotal(inputs, `${terms.measureKey}_target`, person);
  if (target === 0n) target = t.targetMilli;
  if (target === 0n) {
    steps.push({ code: 'target.none', params: {} });
    return 0n;
  }
  const scaledTarget = scale(target);
  if (scaledTarget === 0n) {
    steps.push({ code: 'target.none', params: {} });
    return 0n;
  }
  const attainment = (actual * BPS) / scaledTarget;
  steps.push({ code: 'target.target', params: { targetMilli: str(scaledTarget) } });
  steps.push({ code: 'target.attainment', params: { attainmentBps: str(attainment) } });
  const row = t.thresholds.find((r) => r.upToBps === null || attainment <= r.upToBps);
  const payoutBps = row?.payoutBps ?? 0n;
  const base = scale(t.baseAmountPaise);
  steps.push({
    code: 'target.payout',
    params: { payoutBps: str(payoutBps), basePaise: str(base) },
  });
  return mulDiv(base, payoutBps, BPS, terms.rounding);
}

function slabRaw(
  terms: SchemeTerms,
  person: PersonFacts,
  inputs: readonly InputFact[],
  steps: Step[],
): bigint {
  const s = terms.slab!;
  const actual = measureTotal(inputs, terms.measureKey, person);
  steps.push({
    code: 'measure.actual',
    params: { measure: terms.measureKey, valueMilli: str(actual) },
  });
  if (actual === 0n) return 0n;
  if (s.mode === 'all_units') {
    const row = s.rows.find((r) => r.upToMilli === null || actual <= r.upToMilli);
    if (!row) return 0n;
    const amount = divRound(actual * row.ratePaise, 1000n, terms.rounding);
    steps.push({
      code: 'slab.all',
      params: { unitsMilli: str(actual), ratePaise: str(row.ratePaise), amountPaise: str(amount) },
    });
    return amount;
  }
  let lower = 0n;
  let total = 0n;
  for (const row of s.rows) {
    const upper = row.upToMilli ?? actual;
    const top = actual < upper ? actual : upper;
    if (top > lower) {
      const units = top - lower;
      const part = divRound(units * row.ratePaise, 1000n, terms.rounding);
      total += part;
      steps.push({
        code: 'slab.part',
        params: {
          fromMilli: str(lower),
          toMilli: str(top),
          unitsMilli: str(units),
          ratePaise: str(row.ratePaise),
          amountPaise: str(part),
        },
      });
    }
    lower = upper;
    if (actual <= upper) break;
  }
  return total;
}

/** The part of a cycle a person was eligible for, as the version says (by day, or judged on one day). */
function partOfCycle(
  terms: SchemeTerms,
  cycle: Cycle,
  person: PersonFacts,
  raw: bigint,
  steps: Step[],
): bigint {
  if (terms.personPart === 'cutoff') {
    const day = addDays(cycle.from, Math.min(Math.max(terms.cutoffDay, 1), cycle.days) - 1);
    const ok = eligibleOn(terms, person, day);
    steps.push({ code: 'factor.cutoff', params: { on: day, eligible: ok ? 'yes' : 'no' } });
    return ok ? raw : 0n;
  }
  const n = eligibleDayCount(terms, cycle, person);
  steps.push({
    code: 'factor.byDay',
    params: { eligibleDays: str(n), days: str(cycle.days) },
  });
  return n === cycle.days ? raw : mulDiv(raw, BigInt(n), BigInt(cycle.days), terms.rounding);
}

function applyCaps(
  terms: SchemeTerms,
  cycle: Cycle,
  person: PersonFacts,
  amount: bigint,
  steps: Step[],
): bigint {
  let out = amount;
  if (terms.capPerCyclePaise > 0n) {
    const cap = scaler(terms, cycle)(terms.capPerCyclePaise);
    if (out > cap) {
      out = cap;
      steps.push({ code: 'cap.cycle', params: { capPaise: str(cap) } });
    }
  }
  if (terms.capPerYearPaise > 0n) {
    const left = terms.capPerYearPaise - person.earnedThisYearPaise;
    const remaining = left > 0n ? left : 0n;
    if (out > remaining) {
      out = remaining;
      steps.push({
        code: 'cap.year',
        params: { remainingPaise: str(remaining), year: terms.capYear },
      });
    }
  }
  return out;
}

export function computeCycle(input: CycleInput): CycleResult {
  const { terms, cycle } = input;
  const inputs = [...input.inputs].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const people = [...input.people].sort(byId);
  const allocations =
    terms.kind === 'deal'
      ? dealAllocations(terms, inputs)
      : terms.kind === 'milestone'
        ? milestoneAllocations(terms, inputs)
        : terms.kind === 'referral'
          ? referralAllocations(terms, inputs)
          : [];
  const out: PersonResult[] = people.map((person) => {
    const steps: Step[] = [];
    let raw = 0n;
    let amount = 0n;
    if (terms.kind === 'target' || terms.kind === 'slab') {
      raw =
        terms.kind === 'target'
          ? targetRaw(terms, cycle, person, inputs, steps)
          : slabRaw(terms, person, inputs, steps);
      amount = partOfCycle(terms, cycle, person, raw, steps);
    } else if (terms.kind === 'retention') {
      const r = terms.retention!;
      if (r.until >= cycle.from && r.until <= cycle.to) {
        const ok = eligibleOn(terms, person, r.until);
        steps.push({
          code: ok ? 'retention.stayed' : 'retention.left',
          params: { until: r.until },
        });
        raw = ok ? r.amountPaise : 0n;
        amount = raw;
      }
    } else {
      for (const a of allocations.filter((x) => x.personId === person.personId)) {
        if (!eligibleOn(terms, person, a.on)) {
          steps.push({ code: 'event.notEligible', params: { ref: a.ref, on: a.on } });
          continue;
        }
        if (a.late) steps.push({ code: 'late', params: { ref: a.ref, on: a.on } });
        steps.push(...a.steps);
        raw += a.amount;
      }
      amount = raw;
    }
    amount = applyCaps(terms, cycle, person, amount, steps);
    steps.push({ code: 'result', params: { amountPaise: str(amount) } });
    return { personId: person.personId, amountPaise: amount, rawPaise: raw, steps };
  });
  return { people: out };
}

/**
 * What a late input adds to a cycle already paid, for a scheme measured over the whole cycle (target,
 * slab): the cycle is worked again with the late inputs and the difference from what was paid is an
 * adjustment line in the next cycle. Nobody's adjustment is below zero.
 */
export function lateAdjustments(
  prior: CycleInput,
  late: readonly InputFact[],
  paid: ReadonlyMap<string, bigint>,
): Map<string, { amountPaise: bigint; steps: Step[] }> {
  const after = computeCycle({ ...prior, inputs: [...prior.inputs, ...late] });
  const out = new Map<string, { amountPaise: bigint; steps: Step[] }>();
  for (const p of after.people) {
    const had = paid.get(p.personId) ?? 0n;
    if (p.amountPaise <= had) continue;
    out.set(p.personId, {
      amountPaise: p.amountPaise - had,
      steps: [
        { code: 'late.adjust', params: { newPaise: str(p.amountPaise), paidPaise: str(had) } },
      ],
    });
  }
  return out;
}

/** Retention amounts to take back: awards of a person who left within the clawback period. */
export function retentionClawbacks(
  awards: readonly { awardedOn: string; amountPaise: bigint }[],
  exitDate: string | null,
  clawbackDays: number,
): { awardedOn: string; amountPaise: bigint }[] {
  if (exitDate === null) return [];
  return awards.filter(
    (a) => exitDate >= a.awardedOn && exitDate <= addDays(a.awardedOn, clawbackDays),
  );
}

export const cycleLength = (from: string, to: string): number => daysInclusive(from, to);
export type { Rounding };
