import { describe, expect, it } from 'vitest';
import { partitionReaders, type ExclusionReason, type RosterMember } from './index';

const member = (userId: string, role: RosterMember['role'], joinedAt: string): RosterMember => ({
  userId,
  name: userId,
  role,
  joinedAt,
});
const roster = [
  member('chair', 'presiding', '2026-01-01T00:00:00Z'),
  member('ann', 'member', '2026-02-01T00:00:00Z'),
  member('ext', 'external', '2026-03-01T00:00:00Z'),
];

describe('who will be able to read', () => {
  it('lists everyone when nobody is named', () => {
    const p = partitionReaders(roster, new Map());
    expect(p.readers.map((m) => m.userId)).toEqual(['chair', 'ann', 'ext']);
    expect(p.presidingNamed).toBe(false);
    expect(p.actingPresiding?.userId).toBe('chair');
  });
  it('excludes a named member, shown with the reason', () => {
    const p = partitionReaders(roster, new Map<string, ExclusionReason>([['ann', 'named']]));
    expect(p.readers.map((m) => m.userId)).toEqual(['chair', 'ext']);
    expect(p.excluded).toEqual([{ ...roster[1], reason: 'named' }]);
  });
  it('flags a named presiding member and hands the powers to the longest-serving reader', () => {
    const p = partitionReaders(roster, new Map<string, ExclusionReason>([['chair', 'named']]));
    expect(p.presidingNamed).toBe(true);
    expect(p.actingPresiding?.userId).toBe('ann');
    expect(p.readers.map((m) => m.userId)).toEqual(['ann', 'ext']);
  });
});
