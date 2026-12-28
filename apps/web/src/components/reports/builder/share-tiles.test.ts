import { describe, expect, it } from 'vitest';
import { shareTileReports } from './share-tiles';

const add = { roleIds: ['r2'], userIds: [] };
const tiles = [
  { reportId: 'a', title: 'First tile' },
  { reportId: 'a', title: 'Same report again' },
  { reportId: 'b', title: 'Gone tile' },
  { reportId: 'c', title: 'Not mine' },
  { reportId: 'd', title: 'Refused tile' },
];

describe('sharing the reports on a dashboard', () => {
  it('names every one that could not be read or shared', async () => {
    const shared: { id: string; roleIds: string[] }[] = [];
    const failed = await shareTileReports(tiles, add, {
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
    expect(failed).toEqual(['Gone tile', 'Report d']);
    expect(shared).toEqual([{ id: 'a', roleIds: ['r1', 'r2'], userIds: [] }]);
  });
});
