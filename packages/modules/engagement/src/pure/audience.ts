/*
 * Who something is for, and the group attributes an anonymous answer may carry. Pure.
 */

export interface Audience {
  departmentIds: readonly string[];
  locationIds: readonly string[];
  gradeIds: readonly string[];
  legalEntityIds: readonly string[];
}

export interface Placed {
  departmentId: string;
  locationId: string | null;
  gradeId: string;
  gradeRank: number;
  legalEntityId: string | null;
  /** First day of the current employment. */
  joinedOn: string;
}

export const GROUP_ATTRIBUTES = ['department', 'location', 'grade_band', 'tenure_band'] as const;
export type GroupAttribute = (typeof GROUP_ATTRIBUTES)[number];

export const EVERYONE: Audience = {
  departmentIds: [],
  locationIds: [],
  gradeIds: [],
  legalEntityIds: [],
};

const listed = (list: readonly string[], value: string | null) =>
  list.length === 0 || (value !== null && list.includes(value));

/** Every filter that names something must match. */
export function inAudience(audience: Audience, person: Placed): boolean {
  return (
    listed(audience.departmentIds, person.departmentId) &&
    listed(audience.locationIds, person.locationId) &&
    listed(audience.gradeIds, person.gradeId) &&
    listed(audience.legalEntityIds, person.legalEntityId)
  );
}

export function completedMonths(from: string, to: string): number {
  const [fy, fm, fd] = from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = to.split('-').map(Number) as [number, number, number];
  return Math.max(0, (ty - fy) * 12 + (tm - fm) - (td < fd ? 1 : 0));
}

export interface Bands {
  tenureBands: readonly { label: string; minMonths: number }[];
  gradeBands: readonly { label: string; maxRank: number }[];
}

export function tenureBandOf(bands: Bands['tenureBands'], joinedOn: string, asOf: string) {
  const months = completedMonths(joinedOn, asOf);
  return (
    [...bands].sort((a, b) => b.minMonths - a.minMonths).find((b) => months >= b.minMonths)
      ?.label ?? null
  );
}

export function gradeBandOf(bands: Bands['gradeBands'], rank: number) {
  return (
    [...bands].sort((a, b) => a.maxRank - b.maxRank).find((b) => rank <= b.maxRank)?.label ?? null
  );
}

export function groupValue(
  attribute: GroupAttribute,
  person: Placed,
  bands: Bands,
  asOf: string,
): string | null {
  switch (attribute) {
    case 'department':
      return person.departmentId;
    case 'location':
      return person.locationId;
    case 'grade_band':
      return gradeBandOf(bands.gradeBands, person.gradeRank);
    case 'tenure_band':
      return tenureBandOf(bands.tenureBands, person.joinedOn, asOf);
  }
}

/**
 * The group values stored with one anonymous answer. A value fewer than `n` people of the audience
 * share is not stored at all: its group could never be shown, and storing it would only say more
 * about who answered.
 */
export function storedGroups(
  attributes: readonly GroupAttribute[],
  me: Placed,
  audience: readonly Placed[],
  bands: Bands,
  asOf: string,
  n: number,
): Record<string, string | null> {
  const groups: Record<string, string | null> = {};
  for (const attribute of attributes) {
    const mine = groupValue(attribute, me, bands, asOf);
    const sharing = audience.filter((p) => groupValue(attribute, p, bands, asOf) === mine).length;
    groups[attribute] = mine !== null && sharing >= n ? mine : null;
  }
  return groups;
}
