import { describe, expect, it } from 'vitest';
import { TEAM, line, person } from './fixtures';
import {
  amountsOf,
  checkAgainstRun,
  columnKey,
  columnTotals,
  groupTotals,
  registerColumns,
  registerState,
  sumTotals,
} from './register';

const runOf = (people = TEAM) => ({
  ...sumTotals(people),
  heldNet: people.reduce((a, p) => a + p.heldNet, 0n),
  releasedNet: 0n,
  payNet: people.reduce((a, p) => a + p.payNet, 0n),
});

describe('register', () => {
  it('has a column per pay line: earnings, then deductions, then the employer lines', () => {
    const cols = registerColumns(TEAM);
    expect(cols.map((c) => [c.key, c.effect])).toEqual([
      ['earning.basic', 'earning'],
      ['earning.hra', 'earning'],
      ['late_loss_of_pay:earning', 'earning'],
      ['adjustments:earning', 'earning'],
      ['pf.employee', 'deduction'],
      ['tds', 'deduction'],
      ['pf.employer', 'employer'],
    ]);
    expect(cols.find((c) => c.key === 'late_loss_of_pay:earning')!.label).toBe('Late loss of pay');
  });
  it('groups period lines into one column per section', () => {
    expect(
      columnKey(line('arrears.2026-07.earning.basic', 'earning', 1n, { section: 'arrears' })),
    ).toBe('arrears:earning');
    expect(columnKey(line('earning.basic', 'earning', 1n))).toBe('earning.basic');
  });
  it('column totals add up to the people totals to the paisa', () => {
    const totals = columnTotals(TEAM);
    expect(totals.get('earning.basic')).toBe(12_000_050n);
    expect(totals.get('late_loss_of_pay:earning')).toBe(-133_333n);
    const earningsByColumn = [...totals.entries()]
      .filter(([k]) => registerColumns(TEAM).find((c) => c.key === k)!.effect === 'earning')
      .reduce((a, [, v]) => a + v, 0n);
    expect(earningsByColumn).toBe(sumTotals(TEAM).gross);
  });
  it('agrees with the run when the totals are the run totals, and names every difference otherwise', () => {
    expect(checkAgainstRun(TEAM, runOf())).toEqual([]);
    const wrong = { ...runOf(), net: runOf().net + 1n };
    expect(checkAgainstRun(TEAM, wrong)).toEqual([
      { field: 'net', expected: wrong.net, actual: runOf().net },
    ]);
  });
  it('catches a person whose lines do not add to their own totals (a tampered row)', () => {
    const tampered = [
      ...TEAM.slice(0, 2),
      {
        ...TEAM[2]!,
        lines: TEAM[2]!.lines.map((l) =>
          l.code === 'earning.basic' ? { ...l, amount: l.amount + 1n } : l,
        ),
      },
    ];
    const mismatches = checkAgainstRun(tampered, runOf());
    expect(mismatches.map((m) => m.field)).toContain('lines.gross');
    expect(mismatches.find((m) => m.field === 'lines.gross')!.personId).toBe('3');
  });
  it('totals per department', () => {
    const groups = groupTotals(TEAM, (p) => p.dims.departmentId ?? '');
    const a = groups.find((g) => g.key === 'dA')!;
    expect(a.headcount).toBe(2);
    expect(a.gross).toBe(7_000_000n + 3_866_717n);
    expect(groups.reduce((s, g) => s + g.net, 0n)).toBe(sumTotals(TEAM).net);
  });
  it('states: paid, held, released', () => {
    expect(registerState(TEAM[0]!)).toBe('paid');
    expect(registerState(TEAM[2]!)).toBe('held');
    expect(registerState(person('9', 'd', 'c', [], { releasedNet: 5n }))).toBe('released');
  });
  it('a person amount adds lines of one column', () => {
    const p = person('7', 'd', 'c', [
      line('earning.basic', 'earning', 5n),
      line('arrears.a', 'earning', 2n, { section: 'arrears' }),
      line('arrears.b', 'earning', 3n, { section: 'arrears' }),
    ]);
    expect(amountsOf(p).get('arrears:earning')).toBe(5n);
  });
});
