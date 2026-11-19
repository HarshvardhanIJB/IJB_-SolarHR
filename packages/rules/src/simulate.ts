import type { RuleBook } from './book';
import type { Pin, RuleVersion } from './model';
import { scopeWeight, scopesCompatible } from './scope';
import { datesOverlap, isRegimeSelectorKey } from './validate';

export interface PackDifference {
  readonly packKey: string;
  /** Versions of this pack used only under A (or, for draftImpact, the pinned versions affected). */
  readonly onlyInA: readonly string[];
  /** Versions used only under B (or the drafts that would replace them). */
  readonly onlyInB: readonly string[];
}

function byPack(book: RuleBook, pin: Pin): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const id of pin.versionIds) {
    const key = book.version(id).packKey;
    const set = map.get(key) ?? new Set<string>();
    set.add(id);
    map.set(key, set);
  }
  return map;
}

const sorted = (xs: Iterable<string>) => [...xs].sort();

/**
 * Which packs differ between two pins (for example last month's run and a re-run). A caller
 * re-runs the calculation under each pinned book and diffs only results that touch these packs.
 * Regime selectors appear under their own key, `<pack>:regime`.
 */
export function diffPins(book: RuleBook, a: Pin, b: Pin): PackDifference[] {
  const left = byPack(book, a);
  const right = byPack(book, b);
  const keys = sorted(new Set([...left.keys(), ...right.keys()]));
  const out: PackDifference[] = [];
  for (const key of keys) {
    const l = left.get(key) ?? new Set<string>();
    const r = right.get(key) ?? new Set<string>();
    const onlyInA = sorted([...l].filter((id) => !r.has(id)));
    const onlyInB = sorted([...r].filter((id) => !l.has(id)));
    if (onlyInA.length || onlyInB.length) out.push({ packKey: key, onlyInA, onlyInB });
  }
  return out;
}

/**
 * Which packs of a pinned calculation the given draft versions could change, without re-running
 * it. A draft can change a pinned version's answer when it is for the same pack and regime, its
 * dates overlap, its scope is compatible and it is at least as specific. A draft regime selector
 * also marks its base pack. `onlyInA` lists affected pinned versions, `onlyInB` the drafts.
 */
export function draftImpact(
  book: RuleBook,
  pin: Pin,
  drafts: readonly RuleVersion[],
): PackDifference[] {
  const pinned = pin.versionIds.map((id) => book.version(id));
  const impact = new Map<string, { pinned: Set<string>; drafts: Set<string> }>();
  const note = (key: string, pinnedId: string, draftId: string) => {
    const entry = impact.get(key) ?? { pinned: new Set<string>(), drafts: new Set<string>() };
    entry.pinned.add(pinnedId);
    entry.drafts.add(draftId);
    impact.set(key, entry);
  };
  for (const draft of drafts) {
    for (const p of pinned) {
      if (p.packKey !== draft.packKey || p.regime !== draft.regime) continue;
      if (!datesOverlap(p, draft) || !scopesCompatible(p.scope, draft.scope)) continue;
      if (scopeWeight(draft.scope) < scopeWeight(p.scope)) continue;
      note(p.packKey, p.id, draft.id);
      if (isRegimeSelectorKey(p.packKey)) {
        const base = p.packKey.slice(0, -':regime'.length);
        pinned
          .filter((v) => v.packKey === base && datesOverlap(v, draft))
          .forEach((v) => note(base, v.id, draft.id));
      }
    }
  }
  return sorted(impact.keys()).map((key) => {
    const e = impact.get(key) as { pinned: Set<string>; drafts: Set<string> };
    return { packKey: key, onlyInA: sorted(e.pinned), onlyInB: sorted(e.drafts) };
  });
}
