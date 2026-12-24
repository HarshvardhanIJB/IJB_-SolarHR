import { describe, expect, it } from 'vitest';
import {
  attrition,
  comparisonPeriods,
  inService,
  pageByDates,
  rateOf,
  retention,
  samplePoints,
  services,
  tenureBand,
  upTo,
  type Sight,
  type Stint,
} from './attrition';

const seat = (from: string, departmentId = 'eng', entityId = 'a', see: Sight = 'full') => ({
  see,
  from,
  departmentId,
  gradeId: 'g1',
  entityId,
  locationId: 'pune',
  title: 'Engineer',
});

const stint = (
  personId: string,
  start: string,
  end: string | null = null,
  extra: Partial<Stint> = {},
): Stint => ({
  personId,
  employmentId: `${personId}:${start}`,
  start,
  end,
  closedByExit: false,
  exit: null,
  seats: [seat(start)],
  ...extra,
});

const year = { from: '2026-01-01', to: '2026-12-31' };

describe('services', () => {
  it('carries a transfer between entities on as one service: no leaver, no joiner', () => {
    const all = services([
      stint('asha', '2024-03-01', '2026-06-30', { seats: [seat('2024-03-01', 'eng', 'a')] }),
      stint('asha', '2026-07-01', null, { seats: [seat('2026-07-01', 'eng', 'b')] }),
    ]);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ start: '2024-03-01', end: null, exit: null });
    const byEntity = attrition(all, year, 'entity');
    expect(byEntity.total.leavers).toBe(0);
    expect(byEntity.groups.map((g) => [g.key, g.opening, g.closing, g.leavers])).toEqual([
      ['a', 1, 0, 0],
      ['b', 0, 1, 0],
    ]);
  });

  it('counts a rehire after an exit as a new service, even the very next day', () => {
    const all = services([
      stint('ravi', '2025-01-01', '2026-03-31', { closedByExit: true, exit: 'resigned' }),
      stint('ravi', '2026-04-01'),
    ]);
    expect(all.map((s) => [s.start, s.end, s.exit])).toEqual([
      ['2025-01-01', '2026-03-31', 'resigned'],
      ['2026-04-01', null, null],
    ]);
    const { total } = attrition(all, year, 'department');
    expect([total.leavers, total.resigned, total.opening, total.closing]).toEqual([1, 1, 1, 1]);
  });

  it('keeps a gap without an exit case as two services, ended and not resigned', () => {
    const all = services([
      stint('meena', '2025-01-01', '2026-01-31'),
      stint('meena', '2026-05-01'),
    ]);
    expect(all.map((s) => s.exit)).toEqual(['ended', null]);
  });
});

describe('attrition', () => {
  it('counts someone serving notice until the last day, and as a leaver only once it has passed', () => {
    const all = services([
      stint('a', '2025-01-01'),
      stint('b', '2025-01-01', '2026-12-31', { closedByExit: true, exit: 'resigned' }),
    ]);
    const soFar = upTo(year, '2026-12-24')!;
    expect(soFar.to).toBe('2026-12-24');
    const { total } = attrition(all, soFar, 'department');
    expect([total.closing, total.leavers, total.rate]).toEqual([2, 0, 0]);
    expect(inService(all[1]!, '2026-12-31')).toBe(true);
    expect(inService(all[1]!, '2027-01-01')).toBe(false);
  });

  it('divides leavers by the mean of the start and every month end', () => {
    const all = services([
      stint('a', '2025-01-01'),
      stint('b', '2025-01-01', '2026-02-10', { closedByExit: true, exit: 'ended' }),
    ]);
    const quarter = { from: '2026-01-01', to: '2026-03-31' };
    expect(samplePoints(quarter)).toEqual(['2025-12-31', '2026-01-31', '2026-02-28', '2026-03-31']);
    const { total } = attrition(all, quarter, 'department');
    expect([total.opening, total.closing, total.average, total.ended]).toEqual([2, 1, 1.5, 1]);
    expect(total.rate).toBe(66.7);
  });

  it('gives no rate for a period with no headcount', () => {
    const { groups, total } = attrition(services([stint('a', '2027-05-01')]), year, 'department');
    expect(groups).toEqual([]);
    expect(total).toMatchObject({ average: 0, leavers: 0, rate: null });
    expect(rateOf(0, 0)).toBeNull();
    expect(upTo({ from: '2027-01-01', to: '2027-12-31' }, '2026-12-24')).toBeNull();
  });

  it('groups by tenure as it was on the day', () => {
    expect(tenureBand('2026-01-15', '2026-07-14').key).toBe('under_6m');
    expect(tenureBand('2026-01-15', '2026-07-15').key).toBe('6m_1y');
    expect(tenureBand('2020-01-01', '2026-01-01').key).toBe('5y_more');
  });
});

describe('what a viewer may see', () => {
  it('counts only the seats they see, so a move shows on neither side as a leaving', () => {
    // Asha sat in company b until June 2026 and in company a since; this viewer sees b only.
    const all = services([
      stint('asha', '2024-03-01', '2026-06-30', {
        seats: [seat('2024-03-01', 'eng', 'b', 'full')],
      }),
      stint('asha', '2026-07-01', null, { seats: [seat('2026-07-01', 'eng', 'a', null)] }),
    ]);
    const { groups, total } = attrition(all, year, 'entity');
    expect(groups.map((g) => [g.key, g.opening, g.closing, g.leavers])).toEqual([['b', 1, 0, 0]]);
    expect([total.opening, total.closing, total.leavers]).toEqual([1, 0, 0]);
    expect(retention(all, '2026-12-24', { from: '2024-01-01', to: '2024-12-31' })).toEqual([
      { month: '2024-03', joined: 1, retained: [1, 1, 1], moved: [0, 0, 0] },
    ]);
  });

  it('says neither stayed nor left of someone who has moved out of view', () => {
    // Joined company b in January 2025, in company a since May: this viewer sees b only.
    const all = services([
      stint('c', '2025-01-10', '2025-04-30', { seats: [seat('2025-01-10', 'eng', 'b', 'full')] }),
      stint('c', '2025-05-01', null, { seats: [seat('2025-05-01', 'eng', 'a', null)] }),
    ]);
    expect(retention(all, '2026-12-24', { from: '2025-01-01', to: '2025-12-31' })).toEqual([
      { month: '2025-01', joined: 1, retained: [1, 0, 0], moved: [0, 1, 1] },
    ]);
  });

  it('leaves a leaving out when the seat it happened in is hidden', () => {
    const all = services([
      stint('b', '2025-01-01', '2026-03-31', {
        closedByExit: true,
        exit: 'resigned',
        seats: [seat('2025-01-01', 'eng', 'a', null)],
      }),
    ]);
    expect(attrition(all, year, 'department').total).toMatchObject({ leavers: 0, average: 0 });
  });
});

describe('a capped list', () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    id: String(i),
    on: `2026-01-${String((i % 20) + 1).padStart(2, '0')}`,
  }));
  const read = (limit: number) => async (from: string, to: string) =>
    rows.filter((r) => r.on >= from && r.on <= to).slice(0, limit);

  it('is read whole by halving the dates', async () => {
    const all = await pageByDates(read(5), { from: '1900-01-01', to: '2999-12-31' }, 5);
    expect(all).toHaveLength(25);
  });

  it('says so when one day alone fills it', async () => {
    expect(await pageByDates(read(2), { from: '2026-01-01', to: '2026-01-31' }, 2)).toBeNull();
  });
});

describe('earlier periods', () => {
  it('takes the same number of months before, and the same dates a year earlier', () => {
    expect(comparisonPeriods({ from: '2026-07-01', to: '2026-09-30' })).toEqual({
      previous: { from: '2026-04-01', to: '2026-06-30' },
      yearBefore: { from: '2025-07-01', to: '2025-09-30' },
    });
    expect(comparisonPeriods({ from: '2026-02-01', to: '2026-02-28' }).previous).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(comparisonPeriods({ from: '2026-12-10', to: '2026-12-19' }).previous).toEqual({
      from: '2026-11-30',
      to: '2026-12-09',
    });
  });
});

describe('retention', () => {
  it('reports each mark only when the whole joining month has reached it', () => {
    const all = services([
      stint('a', '2026-01-05'),
      stint('b', '2026-01-20', '2026-05-31', { closedByExit: true, exit: 'resigned' }),
      stint('c', '2026-11-02'),
    ]);
    expect(retention(all, '2026-12-24', year)).toEqual([
      { month: '2026-01', joined: 2, retained: [2, 1, null], moved: [0, 0, null] },
      { month: '2026-11', joined: 1, retained: [null, null, null], moved: [null, null, null] },
    ]);
  });
});
