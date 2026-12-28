/*
 * Adding a dashboard's people to the owner's own reports on its tiles. Kept apart from the screen
 * so that what happens when one cannot be read or shared is tested: each is named, none is skipped
 * in silence.
 */

export interface SharesToAdd {
  roleIds: string[];
  userIds: string[];
}

export async function shareTileReports(
  tiles: readonly { reportId: string; title: string }[],
  add: SharesToAdd,
  api: {
    /** `shares` is null for a report that is not the person's own: it is not theirs to share. */
    fetch: (reportId: string) => Promise<{ name: string; shares: SharesToAdd | null }>;
    share: (input: { id: string } & SharesToAdd) => Promise<unknown>;
  },
): Promise<string[]> {
  const failed: string[] = [];
  const done = new Set<string>();
  for (const tile of tiles) {
    if (done.has(tile.reportId)) continue;
    done.add(tile.reportId);
    let name = tile.title;
    try {
      const report = await api.fetch(tile.reportId);
      name = report.name;
      if (!report.shares) continue;
      await api.share({
        id: tile.reportId,
        roleIds: [...new Set([...report.shares.roleIds, ...add.roleIds])],
        userIds: [...new Set([...report.shares.userIds, ...add.userIds])],
      });
    } catch {
      failed.push(name);
    }
  }
  return failed;
}
