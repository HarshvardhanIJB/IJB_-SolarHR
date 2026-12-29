import { describe, expect, it } from 'vitest';
import { shareTileReports } from './share-tiles';

const add = { roleIds: ['r2'], userIds: ['seen', 'unseen'] };
const offered = { roleIds: ['r1', 'r2'], userIds: ['seen'] };
const tiles = [
  { reportId: 'a', title: 'First tile' },
  { reportId: 'a', title: 'Same report again' },
  { reportId: 'b', title: 'Gone tile' },
  { reportId: 'c', title: 'Not mine' },
  { reportId: 'd', title: 'Refused tile' },
];

describe('sharing the reports on a dashboard', () => {
  it('names every report it could not share and every person it could not add', async () => {
    const shared: { id: string; roleIds: string[]; userIds: string[] }[] = [];
    const done = await shareTileReports(tiles, add, {
      offered,
      fetch: async (id) => {
        if (id === 'b') throw new Error('gone');
        return {
          name: `Report ${id}`,
          shares: id === 'c' ? null : { roleIds: ['r1'], userIds: [] },
        };
      },
      share: async (input) => {
        if (input.id === 'd') throw new Error('refused');
        shared.push(input);
      },
    });
    expect(done).toEqual({ failed: ['Gone tile', 'Report d'], left: ['unseen'] });
    // The person who cannot be offered does not stop the others.
    expect(shared).toEqual([{ id: 'a', roleIds: ['r1', 'r2'], userIds: ['seen'] }]);
  });

  it('keeps one already on the report', async () => {
    const done = await shareTileReports(tiles.slice(0, 1), add, {
      offered,
      fetch: async () => ({ name: 'A', shares: { roleIds: [], userIds: ['unseen'] } }),
      share: async (input) => expect(input.userIds).toEqual(['unseen', 'seen']),
    });
    expect(done).toEqual({ failed: [], left: [] });
  });
});
