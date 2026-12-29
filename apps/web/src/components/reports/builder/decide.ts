/* Two choices the report screens make, kept apart from them so that they are tested. */

export type BuilderMode = 'new' | 'edit' | 'copy' | 'blocked';

/**
 * What the builder is for. Someone else's report that cannot run for this viewer is not rebuilt:
 * what they may not see is not listed to them, so a copy would be wider without saying how.
 */
export function builderMode(
  saved: { mine: boolean; blocked: boolean } | undefined,
  asCopy: boolean,
): BuilderMode {
  if (!saved) return 'new';
  if (!saved.mine) return saved.blocked ? 'blocked' : 'copy';
  return asCopy || saved.blocked ? 'copy' : 'edit';
}

/**
 * A ring shows each slice as a share of the whole, so it is drawn only when the whole is there:
 * nothing left off, nothing withheld or empty, and nothing missing from the report itself.
 */
export function wholeRing(tile: {
  more: number;
  withheld: number;
  empty: number;
  truncated: boolean;
  notes: readonly string[];
}): boolean {
  return (
    tile.more === 0 &&
    tile.withheld === 0 &&
    tile.empty === 0 &&
    !tile.truncated &&
    tile.notes.length === 0
  );
}
