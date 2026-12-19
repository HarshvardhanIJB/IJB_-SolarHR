import { MIN_GROUP_SIZE } from '../constants';

/*
 * The rating distribution of a group. For HR it carries the people of every bucket. For anyone else
 * (a manager looking at their own line) it carries counts only, and only when the group has at least
 * MIN_GROUP_SIZE people: in a smaller group a count per rating would point at one person, so the
 * whole view is suppressed (`suppressed: true`, no counts, no names). The table of a manager's own
 * line is a different read (their own reports' ratings, which they wrote).
 */
export interface RatedPerson {
  personId: string;
  name: string;
  rating: number | null;
}

export interface Bucket {
  rating: number | null;
  count: number;
  /** Names of the people in the bucket: HR only. */
  people: { personId: string; name: string }[];
}

export interface Distribution {
  total: number;
  rated: number;
  suppressed: boolean;
  buckets: Bucket[];
}

export function distribute(
  people: readonly RatedPerson[],
  scale: readonly number[],
  viewer: { hr: boolean },
): Distribution {
  const total = people.length;
  const rated = people.filter((p) => p.rating !== null).length;
  if (!viewer.hr && total < MIN_GROUP_SIZE) {
    return { total, rated, suppressed: true, buckets: [] };
  }
  const buckets: Bucket[] = scale.map((rating) => ({ rating, count: 0, people: [] }));
  const unrated: Bucket = { rating: null, count: 0, people: [] };
  for (const person of people) {
    const bucket = buckets.find((b) => b.rating === person.rating) ?? unrated;
    bucket.count += 1;
    if (viewer.hr) bucket.people.push({ personId: person.personId, name: person.name });
  }
  return { total, rated, suppressed: false, buckets: [...buckets, unrated] };
}

/** Whole-percent share of each bucket among the rated people (rounded down). */
export function shares(distribution: Distribution): Map<number, number> {
  const out = new Map<number, number>();
  if (distribution.rated === 0) return out;
  for (const bucket of distribution.buckets) {
    if (bucket.rating === null) continue;
    out.set(bucket.rating, Math.floor((bucket.count * 100) / distribution.rated));
  }
  return out;
}
