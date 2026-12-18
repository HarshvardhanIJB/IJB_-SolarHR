import { describe, expect, it } from 'vitest';
import { distribute, shares, type RatedPerson } from './distribution';

const person = (n: number, rating: number | null): RatedPerson => ({
  personId: `p${n}`,
  name: `Person ${n}`,
  rating,
});

describe('distribution', () => {
  const six = [
    person(1, 3),
    person(2, 3),
    person(3, 4),
    person(4, 2),
    person(5, 5),
    person(6, null),
  ];

  it('gives HR the people of every bucket', () => {
    const d = distribute(six, [1, 2, 3, 4, 5], { hr: true });
    expect(d.suppressed).toBe(false);
    expect(d.buckets.find((b) => b.rating === 3)?.people.map((p) => p.name)).toEqual([
      'Person 1',
      'Person 2',
    ]);
    expect(d.buckets.find((b) => b.rating === null)?.count).toBe(1);
  });

  it('gives others counts only, and no names', () => {
    const d = distribute(six, [1, 2, 3, 4, 5], { hr: false });
    expect(d.suppressed).toBe(false);
    expect(d.buckets.every((b) => b.people.length === 0)).toBe(true);
    expect(d.buckets.find((b) => b.rating === 3)?.count).toBe(2);
  });

  it('shows others nothing for a group under five, HR still sees it', () => {
    const four = six.slice(0, 4);
    const other = distribute(four, [1, 2, 3, 4, 5], { hr: false });
    expect(other).toEqual({ total: 4, rated: 4, suppressed: true, buckets: [] });
    expect(distribute(four, [1, 2, 3, 4, 5], { hr: true }).suppressed).toBe(false);
  });

  it('gives the share of rated people per rating', () => {
    const d = distribute(six, [1, 2, 3, 4, 5], { hr: true });
    expect(shares(d).get(3)).toBe(40);
    expect(shares(d).get(1)).toBe(0);
  });
});
