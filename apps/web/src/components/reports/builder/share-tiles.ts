/*
 * Adding a dashboard's people to the owner's own reports on its tiles. Kept apart from the screen
 * so that what happens when one cannot be read or shared is tested: each is named, none is skipped
 * in silence.
 */

export interface SharesToAdd {
  roleIds: string[];
  userIds: string[];
}

export interface TileSharing {
  /** Reports that could not be read or shared. */
  failed: string[];
  /**
   * People and roles kept on the dashboard that could not be added to a report: they are not ones
   * the sharer may offer, and were not on that report already.
   */
  left: string[];
}

export async function shareTileReports(
  tiles: readonly { reportId: string; title: string }[],
  add: SharesToAdd,
  api: {
    /** `shares` is null for a report that is not the person's own: it is not theirs to share. */
    fetch: (reportId: string) => Promise<{ name: string; shares: SharesToAdd | null }>;
    share: (input: { id: string } & SharesToAdd) => Promise<unknown>;
    /** Whom this person may offer today. */
    offered: SharesToAdd;
  },
): Promise<TileSharing> {
  const failed: string[] = [];
  const left = new Set<string>();
  const done = new Set<string>();
  for (const tile of tiles) {
    if (done.has(tile.reportId)) continue;
    done.add(tile.reportId);
    let name = tile.title;
    try {
      const report = await api.fetch(tile.reportId);
      name = report.name;
      const shares = report.shares;
      if (!shares) continue;
      // One who cannot be added must not stop the others being added.
      const joined = (part: keyof SharesToAdd) => {
        const may = add[part].filter(
          (id) => api.offered[part].includes(id) || shares[part].includes(id),
        );
        for (const id of add[part]) if (!may.includes(id)) left.add(id);
        return [...new Set([...shares[part], ...may])];
      };
      await api.share({
        id: tile.reportId,
        roleIds: joined('roleIds'),
        userIds: joined('userIds'),
      });
    } catch {
      failed.push(name);
    }
  }
  return { failed, left: [...left] };
}
