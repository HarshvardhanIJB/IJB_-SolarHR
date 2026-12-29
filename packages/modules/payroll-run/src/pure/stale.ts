import type { StaleReason } from './states';

/*
 * Stale detection. When a run is computed it records what it read (markers and keyed hashes, no
 * amounts). Later, the same markers are read again; where they differ the stored results no longer
 * match the facts, and the run says why. A draft run that is stale must be computed again before it
 * can go further; a locked run is never stale (it is frozen).
 */

export interface Fingerprint {
  v: 1;
  snapshot: { periodId: string | null; version: number | null; status: string | null };
  /** `personId:state:mode:releasesRowId` of every person in the run. */
  decisions: string[];
  adjustments: string[];
  holds: string[];
  /** Person → keyed hash of the compensation, dates and details the input was built from. */
  pay: Record<string, string>;
  /** Person → keyed hash of the items the input sources gave. */
  sources: Record<string, string>;
  /** Members of the pay group when it was computed. */
  members: string[];
  policy: string[];
  /** Person → marker of the tax declaration read (absent in runs with none). */
  declarations?: Record<string, string>;
  /** Person → the approved opening-figure versions read (absent in runs with none). */
  opening?: Record<string, string>;
  /** Person → their open absence case and approved pay choice (absent in runs with none). */
  absences?: Record<string, string>;
  /** Supplementary runs only: the rule that decided who was taken in (absent before it had one). */
  supplementaryRule?: number;
  /** Supplementary runs only: whom it pays that HR has left out by hand (absent when none). */
  leftOutSince?: string[];
}

export interface StaleFinding {
  reason: StaleReason;
  /** Person ids concerned (when the reason is about particular people). */
  personIds: string[];
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

function differing(a: Record<string, string>, b: Record<string, string>): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
}

export function staleFindings(stored: Fingerprint, current: Fingerprint): StaleFinding[] {
  const out: StaleFinding[] = [];
  if (stored.supplementaryRule !== current.supplementaryRule)
    out.push({ reason: 'supplementary_rule_changed', personIds: [] });
  const then = stored.leftOutSince ?? [];
  const now = current.leftOutSince ?? [];
  // Whoever's standing changed, either way.
  if (!same(then, now))
    out.push({
      reason: 'left_out_since',
      personIds: [...then, ...now].filter((id) => then.includes(id) !== now.includes(id)).sort(),
    });
  if (stored.snapshot.status !== current.snapshot.status && current.snapshot.status !== 'closed')
    out.push({ reason: 'period_reopened', personIds: [] });
  else if (
    stored.snapshot.version !== current.snapshot.version ||
    stored.snapshot.periodId !== current.snapshot.periodId
  )
    out.push({ reason: 'snapshot_changed', personIds: [] });
  if (!same(stored.adjustments, current.adjustments))
    out.push({ reason: 'adjustment_changed', personIds: [] });
  if (!same(stored.holds, current.holds)) out.push({ reason: 'hold_changed', personIds: [] });
  if (!same(stored.members, current.members) || !same(stored.decisions, current.decisions))
    out.push({ reason: 'people_changed', personIds: [] });
  const pay = differing(stored.pay, current.pay);
  if (pay.length > 0) out.push({ reason: 'pay_changed', personIds: pay });
  // Opening figures are an input from another part of payroll, like the sources.
  const src = [
    ...new Set([
      ...differing(stored.sources, current.sources),
      ...differing(stored.opening ?? {}, current.opening ?? {}),
    ]),
  ].sort();
  if (src.length > 0) out.push({ reason: 'source_changed', personIds: src });
  const declared = differing(stored.declarations ?? {}, current.declarations ?? {});
  if (declared.length > 0) out.push({ reason: 'declaration_changed', personIds: declared });
  const away = differing(stored.absences ?? {}, current.absences ?? {});
  if (away.length > 0) out.push({ reason: 'absence_changed', personIds: away });
  if (!same(stored.policy, current.policy)) out.push({ reason: 'policy_changed', personIds: [] });
  return out;
}
