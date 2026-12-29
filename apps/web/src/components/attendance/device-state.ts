/** What a dry run's counts mean for the import button. */

export interface DryRunCounts {
  toImport: number;
  toConfirm: number;
  unknown: { reads: number }[];
  closed: { reads: number };
  noEmployment: number;
  outsideAccess: number;
  held: number;
}

/** Reads of a file that an import would keep for later although none of them becomes a punch now. */
export const readsToKeep = (r: DryRunCounts): number =>
  r.unknown.reduce((n, x) => n + x.reads, 0) +
  r.closed.reads +
  r.noEmployment +
  r.outsideAccess +
  r.held +
  r.toConfirm;

/**
 * Whether there is anything to do: punches to make, reads to send to a second person (a file's or
 * those already waiting), or, for a file, reads worth keeping for later.
 */
export const canImport = (r: DryRunCounts, of: 'file' | 'waiting'): boolean =>
  r.toImport > 0 || r.toConfirm > 0 || (of === 'file' && readsToKeep(r) > 0);
