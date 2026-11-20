import { describe, expect, it } from 'vitest';
import { aggregateHeadcount, type HeadcountSeat } from './headcount';

const seat = (
  departmentId: string,
  gradeId: string,
  status: HeadcountSeat['status'],
  held: boolean,
): HeadcountSeat => ({ departmentId, gradeId, status, held });

describe('aggregateHeadcount', () => {
  const seats = [
    seat('hr', 'L1', 'active', true),
    seat('hr', 'L5', 'active', true),
    seat('hr', 'L5', 'active', false),
    seat('eng', 'L4', 'active', true),
    seat('eng', 'L4', 'planned', false),
    seat('eng', 'L6', 'frozen', true),
    seat('eng', 'L6', 'closed', false),
  ];
  const plan = aggregateHeadcount(seats, {
    departments: ['eng', 'hr', 'fin'],
    grades: ['L1', 'L4', 'L5', 'L6'],
  });

  it('counts approved (active + planned), filled and open, with frozen apart and closed ignored', () => {
    const eng = plan.byDepartment.find((r) => r.id === 'eng')!;
    expect(eng).toMatchObject({ approved: 2, filled: 1, open: 1, planned: 1, frozen: 1 });
    const hr = plan.byDepartment.find((r) => r.id === 'hr')!;
    expect(hr).toMatchObject({ approved: 3, filled: 2, open: 1, planned: 0, frozen: 0 });
  });

  it('keeps departments and grades with no seats as zero rows, in the given order', () => {
    expect(plan.byDepartment.map((r) => r.id)).toEqual(['eng', 'hr', 'fin']);
    expect(plan.byDepartment[2]).toMatchObject({ approved: 0, filled: 0, open: 0, frozen: 0 });
    expect(plan.byGrade.map((r) => r.id)).toEqual(['L1', 'L4', 'L5', 'L6']);
  });

  it('adds up the same total whichever way it is cut', () => {
    const sum = (rows: typeof plan.byDepartment, key: 'approved' | 'filled' | 'open' | 'frozen') =>
      rows.reduce((n, r) => n + r[key], 0);
    for (const key of ['approved', 'filled', 'open', 'frozen'] as const) {
      expect(sum(plan.byDepartment, key)).toBe(plan.total[key]);
      expect(sum(plan.byGrade, key)).toBe(plan.total[key]);
    }
    expect(plan.total).toMatchObject({ approved: 5, filled: 3, open: 2, frozen: 1 });
    expect(plan.total.approved).toBe(plan.total.filled + plan.total.open);
  });

  it('includes a department or grade it was not told about instead of dropping seats', () => {
    const p = aggregateHeadcount([seat('new', 'L9', 'active', false)], {
      departments: [],
      grades: [],
    });
    expect(p.byDepartment).toHaveLength(1);
    expect(p.total.approved).toBe(1);
  });
});
