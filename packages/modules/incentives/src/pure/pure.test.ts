import { describe, expect, it } from 'vitest';
import {
  computeCycle,
  cycleAfter,
  cycleContaining,
  fromJson,
  lateAdjustments,
  retentionClawbacks,
  splitByBps,
  toJson,
  type Cycle,
  type CycleRule,
  type InputFact,
  type PersonFacts,
  type SchemeTerms,
} from './index';

/*
 * Hand-worked cases. Every name and number is invented. Money is paise: 1 000 000 paise is ₹10,000.
 * Measured values are thousandths (14 500 is 14.5 units).
 */

const CYCLE: Cycle = { from: '2027-01-01', to: '2027-01-14', days: 14, naturalDays: 14 };

const base: SchemeTerms = {
  kind: 'target',
  measureKey: 'sales',
  eligibility: { departments: [], grades: [], designations: [], people: [] },
  noticeEligible: false,
  rounding: 'nearest',
  capPerCyclePaise: 0n,
  capPerYearPaise: 0n,
  capYear: 'fy',
  personPart: 'by_day',
  cutoffDay: 1,
  shortCycle: 'prorate',
  payComponent: 'incentive',
  cycleUnit: 'biweekly',
  cycleAnchor: '2026-12-18',
};

const person = (id: string, over: Partial<PersonFacts> = {}): PersonFacts => ({
  personId: id,
  employeeCode: `E-${id}`,
  segments: [
    { from: '2026-01-01', to: '2027-12-31', department: 'SAL', grade: 'L4', designation: 'EXEC' },
  ],
  noticeFrom: null,
  team: 'SAL',
  earnedThisYearPaise: 0n,
  ...over,
});

const input = (id: string, over: Partial<InputFact>): InputFact => ({
  id,
  measureKey: 'sales',
  personId: null,
  team: null,
  ref: '',
  occurredOn: '2027-01-05',
  periodFrom: '2027-01-01',
  periodTo: '2027-01-14',
  valueMilli: 0n,
  shares: [],
  late: false,
  ...over,
});

const amountOf = (result: ReturnType<typeof computeCycle>, id: string) =>
  result.people.find((p) => p.personId === id)!.amountPaise;

describe('target-based', () => {
  const terms: SchemeTerms = {
    ...base,
    kind: 'target',
    capPerCyclePaise: 2_500_000n,
    target: {
      baseAmountPaise: 2_000_000n,
      targetMilli: 50_000n,
      thresholds: [
        { upToBps: 7999n, payoutBps: 0n },
        { upToBps: 9999n, payoutBps: 5000n },
        { upToBps: 11_999n, payoutBps: 10_000n },
        { upToBps: null, payoutBps: 15_000n },
      ],
    },
  };

  it('92 % attainment pays 50 % of the base: ₹10,000', () => {
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [person('a')],
      inputs: [input('i1', { personId: 'a', valueMilli: 46_000n })],
    });
    expect(amountOf(r, 'a')).toBe(1_000_000n);
    expect(r.people[0]!.steps.map((s) => s.code)).toContain('target.attainment');
  });

  it('124 % attainment is 150 % of ₹20,000 = ₹30,000, held to the ₹25,000 cap', () => {
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [person('a')],
      inputs: [input('i1', { personId: 'a', valueMilli: 62_000n })],
    });
    expect(r.people[0]!.rawPaise).toBe(3_000_000n);
    expect(amountOf(r, 'a')).toBe(2_500_000n);
    expect(r.people[0]!.steps.some((s) => s.code === 'cap.cycle')).toBe(true);
  });

  it('below the first threshold pays nothing; a team input counts for each member', () => {
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [person('a'), person('b')],
      inputs: [
        input('i1', { personId: 'a', valueMilli: 30_000n }),
        input('i2', { team: 'SAL', valueMilli: 20_000n }),
      ],
    });
    // a: 30 + 20 = 50 units = 100 % -> 100 % of base; b: team 20 units = 40 % -> 0
    expect(amountOf(r, 'a')).toBe(2_000_000n);
    expect(amountOf(r, 'b')).toBe(0n);
  });

  it('a person target in an input replaces the scheme target', () => {
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [person('a')],
      inputs: [
        input('i1', { personId: 'a', valueMilli: 20_000n }),
        input('i2', { personId: 'a', measureKey: 'sales_target', valueMilli: 20_000n }),
      ],
    });
    expect(amountOf(r, 'a')).toBe(2_000_000n);
  });

  it('a cycle cut short prorates the base and the target when the version says so', () => {
    const short: Cycle = { from: '2026-12-28', to: '2026-12-31', days: 4, naturalDays: 14 };
    const inputs = [input('i1', { personId: 'a', valueMilli: 13_000n, periodTo: '2026-12-31' })];
    const prorated = computeCycle({ terms, cycle: short, people: [person('a')], inputs });
    // base 2 000 000 * 4/14 = 571 429; target 50 000 * 4/14 = 14 286; 13 000 / 14 286 = 9099 bps -> 50 %
    expect(amountOf(prorated, 'a')).toBe(285_715n);
    const full = computeCycle({
      terms: { ...terms, shortCycle: 'full' },
      cycle: short,
      people: [person('a')],
      inputs,
    });
    // 13 / 50 = 26 % -> below the first threshold
    expect(amountOf(full, 'a')).toBe(0n);
  });
});

describe('slab', () => {
  const rows = [
    { upToMilli: 10_000n, ratePaise: 100_000n },
    { upToMilli: 20_000n, ratePaise: 150_000n },
    { upToMilli: null, ratePaise: 200_000n },
  ];
  const inputs = [input('i1', { personId: 'a', valueMilli: 14_500n })];
  it('all units at the slab the total falls in: 14.5 × ₹1,500 = ₹21,750', () => {
    const r = computeCycle({
      terms: { ...base, kind: 'slab', slab: { mode: 'all_units', rows } },
      cycle: CYCLE,
      people: [person('a')],
      inputs,
    });
    expect(amountOf(r, 'a')).toBe(2_175_000n);
  });
  it('only the units within each slab: 10 × ₹1,000 + 4.5 × ₹1,500 = ₹16,750', () => {
    const r = computeCycle({
      terms: { ...base, kind: 'slab', slab: { mode: 'within_slab', rows } },
      cycle: CYCLE,
      people: [person('a')],
      inputs,
    });
    expect(amountOf(r, 'a')).toBe(1_675_000n);
  });
});

describe('per-deal', () => {
  const dealTerms = (over: Partial<NonNullable<SchemeTerms['deal']>>): SchemeTerms => ({
    ...base,
    kind: 'deal',
    measureKey: 'deal',
    deal: { basis: 'fixed', amountPaise: 0n, shareBps: 0n, ...over },
  });
  it('a share of the deal value, split 60/40: ₹10,00,000 at 1.5 % = ₹15,000 -> ₹9,000 + ₹6,000', () => {
    const r = computeCycle({
      terms: dealTerms({ basis: 'share_of_value', shareBps: 150n }),
      cycle: CYCLE,
      people: [person('a'), person('b')],
      inputs: [
        input('d1', {
          measureKey: 'deal',
          ref: 'DEAL-1',
          valueMilli: 1_000_000_000n,
          shares: [
            { personId: 'a', bps: 6000 },
            { personId: 'b', bps: 4000 },
          ],
        }),
      ],
    });
    expect(amountOf(r, 'a')).toBe(900_000n);
    expect(amountOf(r, 'b')).toBe(600_000n);
  });
  it('the paise left by rounding go to the largest share', () => {
    const split = splitByBps(1_000_001n, [
      { id: 'a', bps: 3333 },
      { id: 'b', bps: 3333 },
      { id: 'c', bps: 3334 },
    ]);
    expect([...split.values()].reduce((x, y) => x + y, 0n)).toBe(1_000_001n);
    expect(split.get('a')).toBe(333_300n);
    expect(split.get('c')).toBe(333_401n);
  });
  it('equal shares: the leftover paisa goes to the lowest person id', () => {
    const split = splitByBps(101n, [
      { id: 'b', bps: 5000 },
      { id: 'a', bps: 5000 },
    ]);
    expect(split.get('a')).toBe(51n);
    expect(split.get('b')).toBe(50n);
  });
  it('a share whose person was not eligible on the deal date is not paid, and the others are unchanged', () => {
    const r = computeCycle({
      terms: dealTerms({ basis: 'fixed', amountPaise: 1_000_000n }),
      cycle: CYCLE,
      people: [
        person('a'),
        person('b', {
          segments: [
            {
              from: '2027-01-10',
              to: '2027-12-31',
              department: 'SAL',
              grade: 'L4',
              designation: 'EXEC',
            },
          ],
        }),
      ],
      inputs: [
        input('d1', {
          measureKey: 'deal',
          ref: 'DEAL-2',
          shares: [
            { personId: 'a', bps: 5000 },
            { personId: 'b', bps: 5000 },
          ],
        }),
      ],
    });
    expect(amountOf(r, 'a')).toBe(500_000n);
    expect(amountOf(r, 'b')).toBe(0n);
  });
  it("a shared deal's working holds only the person's own share", () => {
    const r = computeCycle({
      terms: dealTerms({ basis: 'fixed', amountPaise: 1_000_000n }),
      cycle: CYCLE,
      people: [person('a'), person('b')],
      inputs: [
        input('d1', {
          measureKey: 'deal',
          ref: 'DEAL-3',
          shares: [
            { personId: 'a', bps: 7000 },
            { personId: 'b', bps: 3000 },
          ],
        }),
      ],
    });
    const text = JSON.stringify(r.people.find((p) => p.personId === 'a')!.steps);
    expect(text).toContain('700000');
    expect(text).not.toContain('300000');
  });
});

describe('project milestone', () => {
  it('a fixed ₹30,000 split by role: 50 / 30 / 20 %', () => {
    const terms: SchemeTerms = {
      ...base,
      kind: 'milestone',
      measureKey: 'commissioned',
      milestone: {
        amountPaise: 3_000_000n,
        roleShares: [
          { role: 'engineer', bps: 5000 },
          { role: 'supervisor', bps: 3000 },
          { role: 'manager', bps: 2000 },
        ],
      },
    };
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [person('a'), person('b'), person('c')],
      inputs: [
        input('m1', {
          measureKey: 'commissioned',
          ref: 'SITE-9 commissioned',
          shares: [
            { personId: 'a', role: 'engineer' },
            { personId: 'b', role: 'supervisor' },
            { personId: 'c', role: 'manager' },
          ],
        }),
      ],
    });
    expect(amountOf(r, 'a')).toBe(1_500_000n);
    expect(amountOf(r, 'b')).toBe(900_000n);
    expect(amountOf(r, 'c')).toBe(600_000n);
  });
});

describe('referral', () => {
  const terms: SchemeTerms = {
    ...base,
    kind: 'referral',
    measureKey: 'referral',
    referral: { amountPaise: 500_000n, days: 90n },
  };
  it('pays when the referred joiner completes the days, not before', () => {
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [person('a'), person('b')],
      inputs: [
        input('r1', {
          measureKey: 'referral',
          personId: 'a',
          ref: 'Joiner X',
          valueMilli: 90_000n,
        }),
        input('r2', {
          measureKey: 'referral',
          personId: 'b',
          ref: 'Joiner Y',
          valueMilli: 89_000n,
        }),
      ],
    });
    expect(amountOf(r, 'a')).toBe(500_000n);
    expect(amountOf(r, 'b')).toBe(0n);
  });
});

describe('retention', () => {
  const terms: SchemeTerms = {
    ...base,
    kind: 'retention',
    measureKey: 'retention',
    retention: { amountPaise: 4_000_000n, until: '2027-01-10', clawbackDays: 180 },
  };
  it('pays whoever is still employed on the date', () => {
    const r = computeCycle({
      terms,
      cycle: CYCLE,
      people: [
        person('a'),
        person('b', {
          segments: [
            {
              from: '2026-01-01',
              to: '2027-01-09',
              department: 'SAL',
              grade: 'L4',
              designation: 'EXEC',
            },
          ],
        }),
      ],
      inputs: [],
    });
    expect(amountOf(r, 'a')).toBe(4_000_000n);
    expect(amountOf(r, 'b')).toBe(0n);
  });
  it('a person who leaves within 180 days of the date owes it back; later, not', () => {
    const award = [{ awardedOn: '2027-01-10', amountPaise: 4_000_000n }];
    expect(retentionClawbacks(award, '2027-06-15', 180)).toHaveLength(1);
    expect(retentionClawbacks(award, '2027-07-09', 180)).toHaveLength(1);
    expect(retentionClawbacks(award, '2027-07-10', 180)).toHaveLength(0);
    expect(retentionClawbacks(award, null, 180)).toHaveLength(0);
  });
});

describe('joiner, leaver and seat move inside a cycle', () => {
  const slab = {
    mode: 'all_units' as const,
    rows: [{ upToMilli: null, ratePaise: 100_000n }],
  };
  const inputs = [input('i1', { personId: 'a', valueMilli: 10_000n })];
  const run = (terms: Partial<SchemeTerms>, p: PersonFacts) =>
    amountOf(
      computeCycle({
        terms: { ...base, kind: 'slab', slab, ...terms },
        cycle: CYCLE,
        people: [p],
        inputs,
      }),
      'a',
    );
  const seg = (from: string, to: string, department = 'SAL') => ({
    from,
    to,
    department,
    grade: 'L4',
    designation: 'EXEC',
  });
  it('a joiner on 8 January: by day 7/14 of ₹10,000; with a cut-off on day 7 nothing, on day 8 all', () => {
    const joiner = person('a', { segments: [seg('2027-01-08', '2027-12-31')] });
    expect(run({}, joiner)).toBe(500_000n);
    expect(run({ personPart: 'cutoff', cutoffDay: 7 }, joiner)).toBe(0n);
    expect(run({ personPart: 'cutoff', cutoffDay: 8 }, joiner)).toBe(1_000_000n);
  });
  it('a leaver after 6 January: by day 6/14 = ₹4,285.71; a cut-off on day 7 nothing', () => {
    const leaver = person('a', { segments: [seg('2026-01-01', '2027-01-06')] });
    expect(run({}, leaver)).toBe(428_571n);
    expect(run({ personPart: 'cutoff', cutoffDay: 7 }, leaver)).toBe(0n);
    expect(run({ personPart: 'cutoff', cutoffDay: 6 }, leaver)).toBe(1_000_000n);
  });
  it('a seat move on 10 January out of the eligible department: by day 9/14; the cut-off day decides otherwise', () => {
    const moved = person('a', {
      segments: [seg('2026-01-01', '2027-01-09'), seg('2027-01-10', '2027-12-31', 'OPS')],
    });
    const only = { eligibility: { ...base.eligibility, departments: ['SAL'] } };
    expect(run(only, moved)).toBe(642_857n);
    expect(run({ ...only, personPart: 'cutoff', cutoffDay: 14 }, moved)).toBe(0n);
    expect(run({ ...only, personPart: 'cutoff', cutoffDay: 9 }, moved)).toBe(1_000_000n);
  });
  it('a person on notice is left out unless the version allows it', () => {
    const noticed = person('a', { noticeFrom: '2027-01-08' });
    expect(run({}, noticed)).toBe(500_000n);
    expect(run({ noticeEligible: true }, noticed)).toBe(1_000_000n);
  });
  it('named people are eligible whatever their seat', () => {
    const p = person('a', { employeeCode: 'E-77' });
    const e = { departments: ['OPS'], grades: [], designations: [], people: [] };
    expect(run({ eligibility: e }, p)).toBe(0n);
    expect(run({ eligibility: { ...e, people: ['E-77'] } }, p)).toBe(1_000_000n);
  });
});

describe('caps', () => {
  it('the per-year cap leaves only what is left of the year', () => {
    const r = computeCycle({
      terms: {
        ...base,
        kind: 'slab',
        capPerYearPaise: 1_500_000n,
        slab: { mode: 'all_units', rows: [{ upToMilli: null, ratePaise: 100_000n }] },
      },
      cycle: CYCLE,
      people: [person('a', { earnedThisYearPaise: 1_200_000n })],
      inputs: [input('i1', { personId: 'a', valueMilli: 10_000n })],
    });
    expect(amountOf(r, 'a')).toBe(300_000n);
  });
});

describe('repeatable', () => {
  it('stored and read back, computing again gives the same result to the paisa, in any order', () => {
    const terms: SchemeTerms = {
      ...base,
      kind: 'slab',
      slab: {
        mode: 'within_slab',
        rows: [
          { upToMilli: 10_000n, ratePaise: 99_999n },
          { upToMilli: null, ratePaise: 123_457n },
        ],
      },
    };
    const people = [person('c'), person('a'), person('b')];
    const inputs = [
      input('i3', { personId: 'b', valueMilli: 7_777n }),
      input('i1', { personId: 'a', valueMilli: 12_345n }),
      input('i2', { personId: 'c', valueMilli: 1_001n }),
    ];
    const first = computeCycle({ terms, cycle: CYCLE, people, inputs });
    const stored = fromJson<typeof terms>(toJson(terms));
    const again = computeCycle({
      terms: stored,
      cycle: CYCLE,
      people: fromJson<PersonFacts[]>(toJson([...people].reverse())),
      inputs: fromJson<InputFact[]>(toJson([...inputs].reverse())),
    });
    expect(again).toEqual(first);
  });
});

describe('late inputs', () => {
  it('a late input for a paid cycle becomes the difference in the next one', () => {
    const terms: SchemeTerms = {
      ...base,
      kind: 'slab',
      slab: { mode: 'all_units', rows: [{ upToMilli: null, ratePaise: 100_000n }] },
    };
    const prior = {
      terms,
      cycle: CYCLE,
      people: [person('a')],
      inputs: [input('i1', { personId: 'a', valueMilli: 10_000n })],
    };
    const paid = new Map([['a', 1_000_000n]]);
    const late = [input('i2', { personId: 'a', valueMilli: 2_500n, late: true })];
    const adj = lateAdjustments(prior, late, paid);
    expect(adj.get('a')!.amountPaise).toBe(250_000n);
  });
});

describe('the cycle length is a rule', () => {
  const rules: CycleRule[] = [
    {
      effectiveFrom: '2026-04-01',
      effectiveTo: '2026-12-31',
      unit: 'biweekly',
      anchor: '2026-12-14',
    },
    { effectiveFrom: '2027-01-01', effectiveTo: null, unit: 'monthly', anchor: '2027-01-01' },
  ];
  it('bi-weekly cycles before the date, monthly after', () => {
    expect(cycleContaining('2026-12-20', rules)).toEqual({
      from: '2026-12-14',
      to: '2026-12-27',
      days: 14,
      naturalDays: 14,
    });
    expect(cycleContaining('2027-02-10', rules)).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
      days: 28,
      naturalDays: 28,
    });
  });
  it('the cycle straddling the date ends the day before it and the next starts on it', () => {
    const straddling = cycleContaining('2026-12-30', rules)!;
    expect(straddling).toEqual({ from: '2026-12-28', to: '2026-12-31', days: 4, naturalDays: 14 });
    expect(cycleAfter(straddling, rules)).toEqual({
      from: '2027-01-01',
      to: '2027-01-31',
      days: 31,
      naturalDays: 31,
    });
  });
  it('no version in force means no cycle', () => {
    expect(cycleContaining('2026-03-31', rules)).toBeNull();
  });
});
