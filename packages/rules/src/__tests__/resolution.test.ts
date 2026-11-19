import { describe, expect, it } from 'vitest';
import {
  InMemoryRuleRepository,
  RuleBook,
  RulesError,
  assertTransition,
  diffPins,
  draftImpact,
  fallbackChain,
  findOverlaps,
  loadPinnedBook,
  loadRuleBook,
  rational,
  type RuleVersion,
  type Scope,
} from '../index';
import {
  ALL_PACKS,
  ALL_VERSIONS,
  IN,
  attendanceV1,
  demoFund,
  demoScope,
  fundV1,
  fundV2,
  money,
  rate,
  scopeVersions,
  text,
  version,
} from '../fixtures/invented';

const book = () => RuleBook.create({ packs: ALL_PACKS, versions: ALL_VERSIONS });

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof RulesError) return error.code;
    throw error;
  }
  return 'no error';
}

describe('effective-date boundaries', () => {
  const b = book();
  const at = (date: string) => {
    try {
      return b.resolve('demo_attendance', { date, scope: IN }).versionId;
    } catch (error) {
      return (error as RulesError).code;
    }
  };

  it.each([
    ['2025-12-31', 'NO_RULE'], // day before the first version
    ['2026-01-01', 'demo_attendance.q1'], // first day
    ['2026-03-31', 'demo_attendance.q1'], // last day (inclusive)
    ['2026-04-01', 'demo_attendance.q2'], // next version's first day
    ['2026-05-31', 'demo_attendance.q2'],
    ['2026-06-01', 'NO_RULE'], // gap
    ['2026-06-30', 'NO_RULE'],
    ['2026-07-01', 'demo_attendance.h2'],
    ['2099-12-31', 'demo_attendance.h2'], // open-ended
  ])('%s → %s', (date, expected) => {
    expect(at(date)).toBe(expected);
  });

  it('rejects invalid dates and scopes', () => {
    expect(code(() => b.resolve('demo_attendance', { date: '2026-02-30', scope: IN }))).toBe(
      'INVALID_DATE',
    );
    expect(code(() => b.resolve('demo_attendance', { date: '2026-1-1', scope: IN }))).toBe(
      'INVALID_DATE',
    );
    expect(
      code(() => b.resolve('demo_attendance', { date: '2026-04-01', scope: { country: 'india' } })),
    ).toBe('INVALID_SCOPE');
    expect(code(() => b.resolve('nope', { date: '2026-04-01', scope: IN }))).toBe('UNKNOWN_PACK');
  });

  it('gives typed values', () => {
    const r = b.resolve('demo_fund', { date: '2026-04-01', scope: IN });
    expect(r.money('wage_ceiling')).toBe(1_650_000n);
    expect(r.rate('employee_rate')).toEqual(rational(23n, 200n)); // 11.5 %
    expect(code(() => r.money('employee_rate'))).toBe('FIELD_KIND');
    expect(code(() => r.field('constructor'))).toBe('UNKNOWN_FIELD');
    expect(code(() => r.field('__proto__'))).toBe('UNKNOWN_FIELD');
  });
});

describe('scope fallback', () => {
  const b = RuleBook.create({ packs: [demoScope], versions: scopeVersions });
  const label = (scope: Scope) =>
    b.resolve('demo_scope', { date: '2026-01-01', scope }).text('label');
  const full: Scope = { country: 'IN', state: 'MH', entity: 'E1', grade: 'G1' };

  it('picks the most specific version at every level', () => {
    expect(label(full)).toBe('state+entity+grade');
    expect(label({ country: 'IN', entity: 'E1', grade: 'G1' })).toBe('entity+grade');
    expect(label({ country: 'IN', state: 'MH', grade: 'G1' })).toBe('state+grade');
    expect(label({ country: 'IN', grade: 'G1' })).toBe('grade');
    expect(label({ country: 'IN', state: 'MH', entity: 'E1' })).toBe('state+entity');
    expect(label({ country: 'IN', entity: 'E1' })).toBe('entity');
    expect(label({ country: 'IN', state: 'MH' })).toBe('state');
    expect(label({ country: 'IN' })).toBe('country');
    // Levels the query names but no version names fall back to the next level up.
    expect(label({ country: 'IN', state: 'KA', entity: 'E9', grade: 'G9' })).toBe('country');
    expect(label({ country: 'IN', state: 'KA', entity: 'E1', grade: 'G9' })).toBe('entity');
    expect(label({ country: 'IN', state: 'MH', entity: 'E9', grade: 'G1' })).toBe('state+grade');
  });

  it('falls back one level at a time as versions are removed', () => {
    const order = fallbackChain(full).map(
      (s) =>
        Object.keys(s)
          .filter((k) => k !== 'country')
          .join('+') || 'country',
    );
    expect(order).toEqual([
      'state+entity+grade',
      'entity+grade',
      'state+grade',
      'grade',
      'state+entity',
      'entity',
      'state',
      'country',
    ]);
    let remaining = [...scopeVersions];
    for (const expected of order) {
      const r = RuleBook.create({ packs: [demoScope], versions: remaining });
      expect(r.resolve('demo_scope', { date: '2026-01-01', scope: full }).text('label')).toBe(
        expected,
      );
      remaining = remaining.filter((v) => v.id !== `demo_scope.${expected.replaceAll('+', '-')}`);
    }
    const empty = RuleBook.create({ packs: [demoScope], versions: remaining });
    expect(code(() => empty.resolve('demo_scope', { date: '2026-01-01', scope: full }))).toBe(
      'NO_RULE',
    );
  });

  it('never matches a version for a different state', () => {
    const b2 = RuleBook.create({ packs: [demoScope], versions: [scopeVersions[1] as RuleVersion] });
    expect(
      code(() =>
        b2.resolve('demo_scope', { date: '2026-01-01', scope: { country: 'IN', state: 'KA' } }),
      ),
    ).toBe('NO_RULE');
  });
});

describe('regime switch (old Act / new Code) per state and date', () => {
  const b = book();
  const regime = (state: string, date: string) => {
    const r = b.resolve('demo_wage_def', { date, scope: { country: 'IN', state } });
    return [r.regime, r.versionId, r.selectorVersionId];
  };

  it('switches one state on its date and leaves others on the old Act', () => {
    expect(regime('MH', '2026-03-31')).toEqual([
      'old_act',
      'demo_wage_def.old',
      'demo_wage_def.regime.IN',
    ]);
    expect(regime('MH', '2026-04-01')).toEqual([
      'new_code',
      'demo_wage_def.new',
      'demo_wage_def.regime.MH',
    ]);
    expect(regime('KA', '2026-04-01')).toEqual([
      'old_act',
      'demo_wage_def.old',
      'demo_wage_def.regime.IN',
    ]);
  });

  it('segments a period across the switch', () => {
    const segments = b.resolvePeriod('demo_wage_def', {
      from: '2026-03-20',
      to: '2026-04-10',
      scope: { country: 'IN', state: 'MH' },
    });
    expect(segments.map((s) => [s.from, s.to, s.days, s.resolution?.regime])).toEqual([
      ['2026-03-20', '2026-03-31', 12, 'old_act'],
      ['2026-04-01', '2026-04-10', 10, 'new_code'],
    ]);
  });

  it('fails clearly without a selector or a version for the selected regime', () => {
    const noSelector = RuleBook.create({
      packs: ALL_PACKS,
      versions: ALL_VERSIONS.filter((v) => !v.packKey.endsWith(':regime')),
    });
    expect(code(() => noSelector.resolve('demo_wage_def', { date: '2026-04-01', scope: IN }))).toBe(
      'NO_REGIME',
    );
    const noNew = RuleBook.create({
      packs: ALL_PACKS,
      versions: ALL_VERSIONS.filter((v) => v.id !== 'demo_wage_def.new'),
    });
    expect(
      code(() =>
        noNew.resolve('demo_wage_def', {
          date: '2026-04-01',
          scope: { country: 'IN', state: 'MH' },
        }),
      ),
    ).toBe('NO_RULE');
  });

  it('requires a regime tag exactly on regime-aware packs', () => {
    const untagged = version({
      id: 'w.x',
      packKey: 'demo_wage_def',
      effectiveFrom: '2027-01-01',
      values: { basic_share: rate('50') },
    });
    expect(code(() => RuleBook.create({ packs: ALL_PACKS, versions: [untagged] }))).toBe(
      'INVALID_VERSION',
    );
    const tagged = { ...fundV1, regime: 'old_act' as const };
    expect(code(() => RuleBook.create({ packs: ALL_PACKS, versions: [tagged] }))).toBe(
      'INVALID_VERSION',
    );
    const badRegime = version({
      id: 'r.x',
      packKey: 'demo_wage_def:regime',
      effectiveFrom: '2027-01-01',
      values: { regime: text('both') },
    });
    expect(code(() => RuleBook.create({ packs: ALL_PACKS, versions: [badRegime] }))).toBe(
      'INVALID_VERSION',
    );
  });
});

describe('overlap rejection', () => {
  const later = (from: string, to?: string, extra: Partial<RuleVersion> = {}) =>
    version({
      id: `demo_fund.${from}`,
      packKey: 'demo_fund',
      effectiveFrom: from,
      ...(to ? { effectiveTo: to } : {}),
      values: fundV2.values,
      ...extra,
    });

  it('rejects approved versions that overlap for the same scope', () => {
    expect(
      code(() =>
        RuleBook.create({ packs: [demoFund], versions: [fundV1, fundV2, later('2027-01-01')] }),
      ),
    ).toBe('OVERLAP');
    // one shared day
    expect(
      code(() =>
        RuleBook.create({
          packs: [demoFund],
          versions: [{ ...fundV1, effectiveTo: '2026-04-01' }, fundV2],
        }),
      ),
    ).toBe('OVERLAP');
    expect(
      findOverlaps([fundV1, fundV2, later('2026-06-01', '2026-06-30')]).map(([a, b]) => [
        a.id,
        b.id,
      ]),
    ).toEqual([['demo_fund.2026', 'demo_fund.2026-06-01']]);
  });

  it('allows adjacent dates, other scopes, drafts and retired versions', () => {
    expect(() =>
      RuleBook.create({
        packs: [demoFund],
        versions: [
          fundV1,
          fundV2,
          later('2026-06-01', undefined, { scope: { country: 'IN', state: 'MH' } }),
          later('2026-07-01', undefined, { status: 'draft' }),
          later('2026-08-01', undefined, { status: 'retired' }),
        ],
      }),
    ).not.toThrow();
  });

  it('rejects an end date before the start date and duplicate ids', () => {
    expect(
      code(() =>
        RuleBook.create({
          packs: [demoFund],
          versions: [{ ...fundV1, effectiveTo: '2024-12-31' }],
        }),
      ),
    ).toBe('INVALID_VERSION');
    expect(
      code(() =>
        RuleBook.create({ packs: [demoFund], versions: [fundV1, { ...fundV2, id: fundV1.id }] }),
      ),
    ).toBe('INVALID_VERSION');
  });
});

describe('period segmentation', () => {
  const b = book();

  it('splits at every version change and reports gaps when allowed', () => {
    const segments = b.resolvePeriod(
      'demo_attendance',
      { from: '2026-03-15', to: '2026-07-10', scope: IN },
      { allowGaps: true },
    );
    expect(segments.map((s) => [s.from, s.to, s.days, s.resolution?.versionId ?? null])).toEqual([
      ['2026-03-15', '2026-03-31', 17, 'demo_attendance.q1'],
      ['2026-04-01', '2026-05-31', 61, 'demo_attendance.q2'],
      ['2026-06-01', '2026-06-30', 30, null],
      ['2026-07-01', '2026-07-10', 10, 'demo_attendance.h2'],
    ]);
    expect(
      code(() =>
        b.resolvePeriod('demo_attendance', { from: '2026-03-15', to: '2026-07-10', scope: IN }),
      ),
    ).toBe('NO_RULE');
  });

  it('returns one segment inside a version and handles single days', () => {
    expect(
      b.resolvePeriod('demo_fund', { from: '2026-04-01', to: '2026-04-30', scope: IN }),
    ).toHaveLength(1);
    const day = b.resolvePeriod('demo_fund', { from: '2026-03-31', to: '2026-03-31', scope: IN });
    expect(day.map((s) => [s.days, s.resolution?.versionId])).toEqual([[1, 'demo_fund.2025']]);
    expect(
      code(() => b.resolvePeriod('demo_fund', { from: '2026-04-02', to: '2026-04-01', scope: IN })),
    ).toBe('INVALID_PERIOD');
  });

  it('splits when a more specific scope starts mid-period and merges when it does not apply', () => {
    const mh = version({
      id: 'demo_fund.mh',
      packKey: 'demo_fund',
      scope: { country: 'IN', state: 'MH' },
      effectiveFrom: '2026-04-16',
      values: fundV2.values,
    });
    const b2 = RuleBook.create({ packs: [demoFund], versions: [fundV1, fundV2, mh] });
    const mhSegments = b2.resolvePeriod('demo_fund', {
      from: '2026-04-01',
      to: '2026-04-30',
      scope: { country: 'IN', state: 'MH' },
    });
    expect(mhSegments.map((s) => [s.from, s.to, s.resolution?.versionId])).toEqual([
      ['2026-04-01', '2026-04-15', 'demo_fund.2026'],
      ['2026-04-16', '2026-04-30', 'demo_fund.mh'],
    ]);
    expect(
      b2.resolvePeriod('demo_fund', {
        from: '2026-04-01',
        to: '2026-04-30',
        scope: { country: 'IN', state: 'KA' },
      }),
    ).toHaveLength(1);
  });
});

describe('pins and replay', () => {
  it('replays identical results after newer versions are added', async () => {
    const repo = new InMemoryRuleRepository({ packs: ALL_PACKS, versions: ALL_VERSIONS });
    const live = await loadRuleBook(repo);
    const session = live.session();
    const query = { date: '2026-04-15', scope: { country: 'IN', state: 'MH', grade: 'G1' } };
    const before = session.resolve('demo_fund', query);
    session.resolve('demo_wage_def', query);
    const pin = session.pin();
    expect(pin.versionIds).toEqual([
      'demo_fund.2026',
      'demo_wage_def.new',
      'demo_wage_def.regime.MH',
    ]);

    // A more specific correction arrives later for the same dates, and the old one is retired.
    await repo.saveVersion(
      version({
        id: 'demo_fund.mh.fix',
        packKey: 'demo_fund',
        scope: { country: 'IN', state: 'MH' },
        effectiveFrom: '2026-04-01',
        values: { ...fundV2.values, wage_ceiling: money(1_700_000) },
      }),
    );
    await repo.saveVersion({ ...fundV2, status: 'retired' });

    const newLive = await loadRuleBook(repo);
    expect(newLive.resolve('demo_fund', query).versionId).toBe('demo_fund.mh.fix');

    const replay = await loadPinnedBook(repo, pin);
    const again = replay.resolve('demo_fund', query);
    expect(again.versionId).toBe(before.versionId);
    expect(again.money('wage_ceiling')).toBe(before.money('wage_ceiling'));
    expect(replay.resolve('demo_wage_def', query).regime).toBe('new_code');
    expect(replay.mode).toBe('pinned');
  });

  it('fails clearly when a pinned version is missing', () => {
    expect(code(() => book().pinned({ versionIds: ['does.not.exist'] }))).toBe(
      'PIN_VERSION_MISSING',
    );
  });

  it('pins are sorted and de-duplicated', () => {
    const s = book().session();
    s.resolve('demo_fund', { date: '2026-04-15', scope: IN });
    s.resolve('demo_fund', { date: '2026-04-16', scope: IN });
    s.resolvePeriod('demo_attendance', { from: '2026-03-01', to: '2026-04-30', scope: IN });
    expect(s.pin().versionIds).toEqual([
      'demo_attendance.q1',
      'demo_attendance.q2',
      'demo_fund.2026',
    ]);
  });
});

describe('simulation support', () => {
  it('reports which packs differ between two pins', () => {
    const b = book();
    const march = b.session();
    march.resolve('demo_fund', { date: '2026-03-15', scope: IN });
    march.resolve('demo_prof_tax', { date: '2026-03-15', scope: IN });
    const april = b.session();
    april.resolve('demo_fund', { date: '2026-04-15', scope: IN });
    april.resolve('demo_prof_tax', { date: '2026-04-15', scope: IN });
    expect(diffPins(b, march.pin(), april.pin())).toEqual([
      { packKey: 'demo_fund', onlyInA: ['demo_fund.2025'], onlyInB: ['demo_fund.2026'] },
    ]);
    expect(diffPins(b, march.pin(), march.pin())).toEqual([]);
  });

  it('reports which pinned packs drafts would change, and runs the drafts', () => {
    const b = book();
    const s = b.session();
    const scope = { country: 'IN', state: 'MH' };
    s.resolve('demo_fund', { date: '2026-04-15', scope });
    s.resolve('demo_wage_def', { date: '2026-04-15', scope });
    s.resolve('demo_prof_tax', { date: '2026-04-15', scope });
    const pin = s.pin();
    const fundDraft = version({
      id: 'demo_fund.draft',
      packKey: 'demo_fund',
      status: 'draft',
      effectiveFrom: '2026-04-01',
      values: { ...fundV2.values, employee_rate: rate('12.25') },
    });
    const otherState = version({
      id: 'demo_fund.ka',
      packKey: 'demo_fund',
      status: 'draft',
      scope: { country: 'IN', state: 'KA' },
      effectiveFrom: '2026-04-01',
      values: fundV2.values,
    });
    // Not overlapping the pinned dates: cannot change anything.
    const past = version({
      id: 'demo_fund.past',
      packKey: 'demo_fund',
      status: 'draft',
      scope,
      effectiveFrom: '2024-01-01',
      effectiveTo: '2024-12-31',
      values: fundV2.values,
    });
    const regimeDraft = version({
      id: 'regime.draft',
      packKey: 'demo_wage_def:regime',
      status: 'draft',
      scope,
      effectiveFrom: '2026-04-01',
      values: { regime: text('old_act') },
    });
    expect(draftImpact(b, pin, [fundDraft, otherState, past, regimeDraft])).toEqual([
      // Conservative: the pin does not record queries, so a KA draft could affect a country version.
      {
        packKey: 'demo_fund',
        onlyInA: ['demo_fund.2026'],
        onlyInB: ['demo_fund.draft', 'demo_fund.ka'],
      },
      { packKey: 'demo_wage_def', onlyInA: ['demo_wage_def.new'], onlyInB: ['regime.draft'] },
      {
        packKey: 'demo_wage_def:regime',
        onlyInA: ['demo_wage_def.regime.MH'],
        onlyInB: ['regime.draft'],
      },
    ]);

    const simulated = b.pinned(pin).withDrafts([fundDraft, regimeDraft]);
    const sim = simulated.session();
    expect(sim.resolve('demo_fund', { date: '2026-04-15', scope }).rate('employee_rate')).toEqual(
      rational(49n, 400n),
    );
    // The pinned book only knows the versions the run used: no country selector was pinned.
    expect(code(() => sim.resolve('demo_wage_def', { date: '2026-04-15', scope: IN }))).toBe(
      'NO_REGIME',
    );
    expect(code(() => sim.resolve('demo_wage_def', { date: '2026-04-15', scope }))).toBe('NO_RULE'); // old_act version is not in the pin
    sim.resolve('demo_prof_tax', { date: '2026-04-15', scope });
    expect(diffPins(simulated, pin, sim.pin())).toEqual([
      { packKey: 'demo_fund', onlyInA: ['demo_fund.2026'], onlyInB: ['demo_fund.draft'] },
      { packKey: 'demo_wage_def', onlyInA: ['demo_wage_def.new'], onlyInB: [] },
      { packKey: 'demo_wage_def:regime', onlyInA: ['demo_wage_def.regime.MH'], onlyInB: [] },
    ]);
    // Live data is untouched.
    expect(b.resolve('demo_fund', { date: '2026-04-15', scope }).versionId).toBe('demo_fund.2026');
  });
});

describe('repository and status transitions', () => {
  it('rejects overlapping approved saves and invalid data', async () => {
    const repo = new InMemoryRuleRepository({ packs: ALL_PACKS, versions: ALL_VERSIONS });
    const overlap = version({
      id: 'demo_fund.overlap',
      packKey: 'demo_fund',
      effectiveFrom: '2026-05-01',
      values: fundV2.values,
    });
    await expect(repo.saveVersion(overlap)).rejects.toMatchObject({ code: 'OVERLAP' });
    await expect(repo.saveVersion({ ...overlap, status: 'draft' })).resolves.toBeUndefined();
    // Approving the draft is the same overlap.
    await expect(repo.saveVersion({ ...overlap, status: 'approved' })).rejects.toMatchObject({
      code: 'OVERLAP',
    });
    await expect(
      repo.saveVersion({ ...overlap, id: 'bad', values: { employee_rate: rate('1') } }),
    ).rejects.toMatchObject({ code: 'INVALID_VERSION' });
    await expect(repo.savePack(demoFund)).rejects.toMatchObject({ code: 'INVALID_PACK' });
    expect(
      (await repo.listVersions({ packKeys: ['demo_fund'], statuses: ['draft'] })).map((v) => v.id),
    ).toEqual(['demo_fund.overlap']);
  });

  it('closes an open version so a successor can start', async () => {
    const repo = new InMemoryRuleRepository({ packs: ALL_PACKS, versions: ALL_VERSIONS });
    const successor = version({
      id: 'demo_fund.2027',
      packKey: 'demo_fund',
      effectiveFrom: '2027-04-01',
      values: fundV2.values,
    });
    await expect(repo.saveVersion(successor)).rejects.toMatchObject({ code: 'OVERLAP' });
    await repo.saveVersion({ ...fundV2, effectiveTo: '2027-03-31' });
    await repo.saveVersion(successor);
    const b = await loadRuleBook(repo);
    expect(b.resolve('demo_fund', { date: '2027-03-31', scope: IN }).versionId).toBe(
      'demo_fund.2026',
    );
    expect(b.resolve('demo_fund', { date: '2027-04-01', scope: IN }).versionId).toBe(
      'demo_fund.2027',
    );
  });

  it('allows only the permitted changes to approved and retired versions', () => {
    const t = (prev: RuleVersion, next: RuleVersion) => code(() => assertTransition(prev, next));
    const draft: RuleVersion = { ...fundV2, status: 'draft' };
    expect(t(draft, { ...draft, values: fundV1.values })).toBe('no error');
    expect(t(draft, fundV2)).toBe('no error');
    expect(t(fundV2, { ...fundV2, values: fundV1.values })).toBe('INVALID_TRANSITION');
    expect(t(fundV2, { ...fundV2, scope: { country: 'IN', state: 'MH' } })).toBe(
      'INVALID_TRANSITION',
    );
    expect(t(fundV2, { ...fundV2, effectiveFrom: '2026-04-02' })).toBe('INVALID_TRANSITION');
    expect(t(fundV2, { ...fundV2, status: 'draft' })).toBe('INVALID_TRANSITION');
    expect(t(fundV2, { ...fundV2, effectiveTo: '2026-12-31' })).toBe('no error');
    expect(t(fundV1, { ...fundV1, effectiveTo: '2026-02-28' })).toBe('no error');
    expect(t(fundV1, { ...fundV1, effectiveTo: '2026-04-30' })).toBe('INVALID_TRANSITION');
    const open: RuleVersion = { ...fundV1 };
    delete open.effectiveTo;
    expect(t(fundV1, open)).toBe('INVALID_TRANSITION');
    expect(t(fundV2, { ...fundV2, status: 'retired' })).toBe('no error');
    const retired: RuleVersion = { ...fundV2, status: 'retired' };
    expect(t(retired, { ...retired, status: 'approved' })).toBe('INVALID_TRANSITION');
    expect(t(retired, retired)).toBe('no error');
    expect(t(fundV2, { ...fundV2, packKey: 'demo_wage_def' })).toBe('INVALID_TRANSITION');
  });

  it('returns copies, so callers cannot mutate stored versions', async () => {
    const repo = new InMemoryRuleRepository({ packs: ALL_PACKS, versions: [attendanceV1] });
    const [first] = await repo.getVersions([attendanceV1.id, 'missing']);
    (first as RuleVersion).values = {};
    const [second] = await repo.getVersions([attendanceV1.id]);
    expect(Object.keys((second as RuleVersion).values)).toEqual([
      'grace_minutes',
      'late_marks_per_half_day',
    ]);
  });
});
