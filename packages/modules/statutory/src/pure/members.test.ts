import { describe, expect, it } from 'vitest';
import { buildMembers, amountDue, kindCandidates, totalsOf, type BuildInput } from './members';
import { mismatchesOf, reconcile } from './reconcile';
import { line, person, TEAM } from './fixtures';

const input = (over: Partial<BuildInput> = {}): BuildInput => ({
  kind: 'pf',
  stateCode: null,
  periodTo: '2026-08-31',
  people: TEAM,
  edliCeiling: 1500000n,
  hasUan: new Set(TEAM.map((p) => p.personId)),
  hasEsic: new Set(),
  ...over,
});

describe('members of a filing', () => {
  it('sums the stored lines per person and reads the EDLI wage from the ceiling', () => {
    const { members, problems } = buildMembers(input());
    expect(problems).toEqual([]);
    expect(members).toHaveLength(3);
    expect(members[0]!.amounts.pfEmployee).toBe(180000n);
    expect(members[0]!.wages).toMatchObject({ epf: 1500000n, eps: 1500000n, edli: 1500000n });
    expect(buildMembers(input({ edliCeiling: 1000000n })).members[0]!.wages.edli).toBe(1000000n);
  });

  it('lists a person without a UAN by name and blocks', () => {
    const { problems } = buildMembers(
      input({ hasUan: new Set([TEAM[0]!.personId, TEAM[2]!.personId]) }),
    );
    expect(problems).toEqual([
      {
        code: 'NO_UAN',
        blocking: true,
        personId: TEAM[1]!.personId,
        name: 'Bhavna Demo-Stat',
        detail: null,
      },
    ]);
  });

  it('blocks when a wage cannot be found or the EDLI ceiling is unknown, never writing a zero', () => {
    const lost = person(4, 'Dilip Demo-Stat', {
      wages: { pfWage: null, contributionWage: null, epsWage: null, esiWage: null },
    });
    const { problems } = buildMembers(input({ people: [lost], hasUan: new Set([lost.personId]) }));
    expect(
      problems
        .filter((p) => p.code === 'WAGE_NOT_FOUND')
        .map((p) => p.detail)
        .sort(),
    ).toEqual(['edli', 'eps', 'pf']);
    expect(
      buildMembers(input({ edliCeiling: null })).problems.every((p) => p.code === 'WAGE_NOT_FOUND'),
    ).toBe(true);
  });

  it('adds a supplementary run of the month to the same member and notes both runs', () => {
    const extra = person(
      1,
      'Anil Demo-Stat',
      { runId: '00000000-0000-4000-8000-0000000000bb', runKind: 'supplementary' },
      [line('pf.employee', 1200n), line('pf.employer_epf', 367n)],
    );
    const { members } = buildMembers(input({ people: [...TEAM, extra] }));
    expect(members).toHaveLength(3);
    expect(members[0]!.amounts.pfEmployee).toBe(181200n);
    expect(members[0]!.runIds).toHaveLength(2);
  });

  it('lists arrears for earlier months beside the file, never merged into the month', () => {
    const withArrears = person(1, 'Anil Demo-Stat', {}, [
      line('pf.employee', 180000n),
      line('arrears.2026-07-01.pf.employee', 3600n, 'deduction', 'arrears', '2026-07-01'),
      line('arrears.2026-07-01.earning.basic', 90000n, 'earning', 'arrears', '2026-07-01'),
    ]);
    const { members, arrears } = buildMembers(input({ people: [withArrears] }));
    expect(members[0]!.amounts.pfEmployee).toBe(180000n);
    expect(arrears).toEqual([
      expect.objectContaining({
        forPeriod: '2026-07-01',
        code: 'pf.employee',
        amount: 3600n,
        name: 'Anil Demo-Stat',
      }),
    ]);
  });

  it('puts people in a state’s statement by their work state, and blocks one without a state', () => {
    const elsewhere = person(5, 'Esha Demo-Stat', { workState: 'KA' });
    const nowhere = person(6, 'Farid Demo-Stat', { workState: null });
    const { members, problems } = buildMembers(
      input({ kind: 'pt', stateCode: 'MH', people: [...TEAM, elsewhere, nowhere] }),
    );
    expect(members.map((m) => m.name)).toEqual([
      'Anil Demo-Stat',
      'Bhavna Demo-Stat',
      'Chitra Demo-Stat',
    ]);
    expect(problems).toEqual([
      expect.objectContaining({ code: 'NO_WORK_STATE', name: 'Farid Demo-Stat', blocking: true }),
    ]);
  });

  it('needs an ESI number for every ESI member and counts the last working day', () => {
    const covered = person(
      7,
      'Gita Demo-Stat',
      {
        time: {
          payableDays: '12',
          lopDays: '0',
          employedFrom: '2026-08-01',
          employedTo: '2026-08-12',
        },
        wages: { pfWage: null, contributionWage: null, epsWage: null, esiWage: 1800000n },
      },
      [line('esi.employee', 13500n), line('esi.employer', 58500n)],
    );
    const built = buildMembers(input({ kind: 'esi', people: [covered], hasEsic: new Set() }));
    expect(built.problems).toEqual([
      expect.objectContaining({ code: 'NO_ESIC', name: 'Gita Demo-Stat' }),
    ]);
    expect(built.members[0]).toMatchObject({
      lastWorkingDay: '2026-08-12',
      wages: { esi: 1800000n },
    });
    expect(kindCandidates('esi', [covered, ...TEAM])).toEqual([covered.personId]);
  });

  it('totals the amounts and the challan due', () => {
    const { members } = buildMembers(input());
    const totals = totalsOf('pf', members, [{ adminCharges: 22500n }]);
    expect(totals).toMatchObject({
      members: 3,
      pfEmployee: 540000n,
      pfAdminShares: 22500n,
      pfAdminCharges: 22500n,
    });
    expect(amountDue('pf', totals)).toBe(540000n + 165000n + 375000n + 22500n + 22500n);
    expect(amountDue('pt', totalsOf('pt', members))).toBe(60000n);
  });
});

describe('the payroll comparison', () => {
  const people = TEAM;
  const run = {
    runId: 'r',
    employerContributions: 3n * 195000n,
    deductions: 3n * 200000n,
    establishments: [{ totalEpfWages: 4500000n, adminCharges: 22500n, topUp: 0n }],
  };
  const { members } = buildMembers(input());
  const totals = totalsOf('pf', members, run.establishments);
  const base = { kind: 'pf' as const, stateCode: null, people, members, totals };

  it('ties every total to the paisa and names each difference', () => {
    const checks = reconcile({ ...base, runs: [run] });
    expect(mismatchesOf(checks)).toEqual([]);
    expect(checks.map((c) => c.key)).toEqual(
      expect.arrayContaining([
        'employer_contributions',
        'deductions',
        'epf_wages',
        'admin_charges',
        'code_total',
      ]),
    );
    const off = reconcile({
      ...base,
      runs: [{ ...run, employerContributions: run.employerContributions + 1n }],
    });
    expect(mismatchesOf(off)).toEqual([
      { key: 'employer_contributions', code: null, filing: 585000n, payroll: 585001n, ok: false },
    ]);
  });

  it('notices a member dropped from the file', () => {
    const fewer = members.slice(1);
    const checks = reconcile({
      ...base,
      members: fewer,
      totals: totalsOf('pf', fewer, run.establishments),
      runs: [run],
    });
    expect(mismatchesOf(checks).map((c) => c.key)).toEqual(
      expect.arrayContaining(['epf_wages', 'code_total']),
    );
  });

  it('does not compare EPF wages when the run recomputed earlier months', () => {
    const recomputed = person(1, 'Anil Demo-Stat', {}, [
      ...TEAM[0]!.lines,
      line('arrears.2026-07-01.earning.basic', 90000n, 'earning', 'arrears', '2026-07-01'),
    ]);
    const checks = reconcile({
      ...base,
      people: [recomputed, TEAM[1]!, TEAM[2]!],
      runs: [
        { ...run, establishments: [{ totalEpfWages: 9999999n, adminCharges: 22500n, topUp: 0n }] },
      ],
    });
    expect(checks.find((c) => c.key === 'epf_wages')).toMatchObject({ ok: true, skipped: true });
  });
});

describe('a member paid after they left (WP-39): no employment in the period', () => {
  // A supplementary run pays Esha a bonus after she left: the engine stores no days for her.
  const after = (lines: ReturnType<typeof line>[]) =>
    person(
      5,
      'Esha Demo-Stat',
      {
        runKind: 'supplementary',
        gross: 3000000n,
        time: null,
        wages: { pfWage: 1500000n, contributionWage: 1500000n, epsWage: 1500000n, esiWage: null },
      },
      lines,
    );

  it('is left out of every filing when the after-exit pack applied no levy (no lines)', () => {
    const esha = after([line('oneoff.src.bonus.bonus', 3000000n, 'earning', 'earnings')]);
    for (const kind of ['pf', 'esi', 'pt', 'lwf'] as const) {
      const built = buildMembers(
        input({ kind, stateCode: 'MH', people: [esha], hasUan: new Set([esha.personId]) }),
      );
      expect(built, kind).toEqual({ members: [], arrears: [], problems: [] });
    }
  });

  it('is included with no days and no last working day when the pack applied provident fund', () => {
    const esha = after([
      line('oneoff.src.bonus.bonus', 3000000n, 'earning', 'earnings'),
      line('pf.employee', 180000n),
      line('pf.employer_epf', 55000n),
      line('pf.eps', 125000n),
      line('pf.edli', 7500n),
    ]);
    const { members, problems } = buildMembers(
      input({ people: [esha], hasUan: new Set([esha.personId]) }),
    );
    expect(problems).toEqual([]);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({
      payableDays: '0',
      lopDays: '0',
      lastWorkingDay: null,
      amounts: { pfEmployee: 180000n, pfEps: 125000n },
      wages: { epf: 1500000n, eps: 1500000n, edli: 1500000n },
    });
  });
});
