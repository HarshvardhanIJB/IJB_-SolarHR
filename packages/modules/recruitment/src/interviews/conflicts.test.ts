import { describe, expect, it } from 'vitest';
import { findConflicts, overlaps } from './conflicts';

const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 20, h, m));
const slot = (a: [number, number?], b: [number, number?]) => ({
  startsAt: at(...a),
  endsAt: at(...b),
});

describe('overlaps', () => {
  it('detects any shared minute', () => {
    expect(overlaps(slot([10], [11]), slot([10, 30], [11, 30]))).toBe(true);
    expect(overlaps(slot([10], [12]), slot([10, 30], [11]))).toBe(true);
  });
  it('treats back-to-back slots as free', () => {
    expect(overlaps(slot([10], [11]), slot([11], [12]))).toBe(false);
    expect(overlaps(slot([11], [12]), slot([10], [11]))).toBe(false);
  });
});

describe('findConflicts', () => {
  const busy = [
    { interviewId: 'a', userId: 'u1', ...slot([10], [11]) },
    { interviewId: 'b', userId: 'u2', ...slot([14], [15]) },
    { interviewId: 'c', userId: null, ...slot([10, 30], [11, 30]) },
  ];
  it('names the interview and the person for each overlap, earliest first', () => {
    const found = findConflicts(slot([10, 15], [11, 15]), busy);
    expect(found.map((c) => [c.interviewId, c.userId])).toEqual([
      ['a', 'u1'],
      ['c', null],
    ]);
  });
  it('ignores the interview that is being moved', () => {
    const found = findConflicts(slot([10, 15], [11, 15]), busy, { ignoreInterviewId: 'a' });
    expect(found.map((c) => c.interviewId)).toEqual(['c']);
  });
  it('finds nothing in a free slot', () => {
    expect(findConflicts(slot([12], [13]), busy)).toEqual([]);
  });
});
