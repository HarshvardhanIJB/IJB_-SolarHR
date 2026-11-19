import { RulesError } from './errors';
import { checkComponents } from './formula/components';
import { checkFormula } from './formula/formula';
import { REGIMES, type FieldValue, type PackDefinition, type RuleVersion } from './model';
import { scopeKey } from './scope';
import { stableStringify } from './serialize';

/** Key of the system pack that selects old Act / new Code for a regime-aware pack. */
export function regimeSelectorKey(packKey: string): string {
  return `${packKey}:regime`;
}

export function isRegimeSelectorKey(key: string): boolean {
  return key.endsWith(':regime');
}

/** Shape of `<key>:regime`: one text field `regime` with values old_act / new_code. */
export function regimeSelectorDefinition(pack: PackDefinition): PackDefinition {
  return {
    key: regimeSelectorKey(pack.key),
    label: `${pack.label}: regime`,
    regimeAware: false,
    fields: [{ name: 'regime', kind: 'text', options: [...REGIMES] }],
  };
}

/** Problems with a version's data against its pack shape (empty when valid). */
export function versionShapeIssues(
  pack: PackDefinition,
  version: RuleVersion,
  packs: ReadonlyMap<string, PackDefinition>,
): string[] {
  const issues: string[] = [];
  if (pack.regimeAware && version.regime === undefined)
    issues.push('Version needs a regime (old_act or new_code).');
  if (!pack.regimeAware && version.regime !== undefined)
    issues.push('This pack is not regime-aware; remove the regime.');
  const names = new Set(pack.fields.map((f) => f.name));
  for (const key of Object.keys(version.values)) {
    if (!names.has(key)) issues.push(`Unknown field "${key}".`);
  }
  for (const spec of pack.fields) {
    const value: FieldValue | undefined = Object.prototype.hasOwnProperty.call(
      version.values,
      spec.name,
    )
      ? version.values[spec.name]
      : undefined;
    const at = `Field "${spec.name}"`;
    if (!value) {
      issues.push(`${at} is missing.`);
      continue;
    }
    if (value.kind !== spec.kind) {
      issues.push(`${at} must be ${spec.kind}, not ${value.kind}.`);
      continue;
    }
    switch (spec.kind) {
      case 'text':
        if (spec.options && value.kind === 'text' && !spec.options.includes(value.value)) {
          issues.push(`${at} must be one of: ${spec.options.join(', ')}.`);
        }
        break;
      case 'slabs':
        if (
          value.kind === 'slabs' &&
          (value.mode !== spec.mode || value.basis !== spec.basis || value.result !== spec.result)
        ) {
          issues.push(`${at} must be a ${spec.mode} slab table of ${spec.basis} → ${spec.result}.`);
        }
        break;
      case 'lookup':
        if (
          value.kind === 'lookup' &&
          (value.result !== spec.result || value.dimensions.join() !== spec.dimensions.join())
        ) {
          issues.push(
            `${at} must be a lookup by ${spec.dimensions.join(' × ')} giving ${spec.result}.`,
          );
        }
        break;
      case 'formula':
        if (value.kind === 'formula') {
          const r = checkFormula(
            value.source,
            { variables: spec.variables, packs },
            { result: spec.result },
          );
          if (!r.ok)
            r.diagnostics.forEach((d) =>
              issues.push(`${at}: ${d.message} (line ${d.line}, column ${d.column})`),
            );
        }
        break;
      case 'components':
        if (value.kind === 'components') {
          const r = checkComponents(value.components, { variables: spec.variables, packs });
          if (!r.ok) {
            r.diagnostics.forEach((d) =>
              issues.push(
                `${at}, component "${d.component ?? '?'}" ${d.part ?? ''}: ${d.message} (line ${d.line}, column ${d.column})`,
              ),
            );
          }
        }
        break;
      default:
        break;
    }
  }
  return issues;
}

function overlaps(a: RuleVersion, b: RuleVersion): boolean {
  const aEnd = a.effectiveTo ?? '9999-12-31';
  const bEnd = b.effectiveTo ?? '9999-12-31';
  return a.effectiveFrom <= bEnd && b.effectiveFrom <= aEnd;
}

export function datesOverlap(a: RuleVersion, b: RuleVersion): boolean {
  return overlaps(a, b);
}

/**
 * Pairs of approved versions of the same pack, scope and regime whose dates overlap.
 * Such pairs are rejected: resolution must never have to choose between them.
 */
export function findOverlaps(
  versions: readonly RuleVersion[],
): Array<readonly [RuleVersion, RuleVersion]> {
  const groups = new Map<string, RuleVersion[]>();
  for (const v of versions) {
    if (v.status !== 'approved') continue;
    const key = `${v.packKey}|${scopeKey(v.scope)}|${v.regime ?? '-'}`;
    const list = groups.get(key) ?? [];
    list.push(v);
    groups.set(key, list);
  }
  const pairs: Array<readonly [RuleVersion, RuleVersion]> = [];
  for (const list of groups.values()) {
    list.sort((a, b) =>
      a.effectiveFrom < b.effectiveFrom ? -1 : a.effectiveFrom > b.effectiveFrom ? 1 : 0,
    );
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i] as RuleVersion;
        const b = list[j] as RuleVersion;
        if (overlaps(a, b)) pairs.push([a, b]);
      }
    }
  }
  return pairs;
}

export function assertNoOverlaps(versions: readonly RuleVersion[]): void {
  const pairs = findOverlaps(versions);
  if (pairs.length > 0) {
    const [a, b] = pairs[0] as readonly [RuleVersion, RuleVersion];
    throw new RulesError(
      'OVERLAP',
      `Approved versions "${a.id}" and "${b.id}" of "${a.packKey}" overlap for the same scope.`,
      { pairs: pairs.map(([x, y]) => [x.id, y.id]) },
    );
  }
}

const frozenContent = (v: RuleVersion) => {
  const rest: Partial<RuleVersion> = { ...v };
  delete rest.status;
  delete rest.effectiveTo;
  return stableStringify(rest);
};

/**
 * Allowed changes when saving a version over an existing one with the same id:
 *  - draft: anything (it is still being edited);
 *  - approved: only status → retired, and setting or moving effectiveTo earlier (closing it);
 *    data, scope, regime and start date are immutable so pinned results stay reproducible;
 *  - retired: nothing.
 */
export function assertTransition(previous: RuleVersion | undefined, next: RuleVersion): void {
  if (!previous) return;
  const fail = (why: string) => {
    throw new RulesError('INVALID_TRANSITION', `Version "${next.id}": ${why}`, { id: next.id });
  };
  if (previous.packKey !== next.packKey) fail('pack cannot change.');
  if (previous.status === 'draft') return;
  if (previous.status === 'retired') {
    if (stableStringify(previous) !== stableStringify(next))
      fail('retired versions cannot change.');
    return;
  }
  if (next.status === 'draft') fail('an approved version cannot return to draft.');
  if (frozenContent(previous) !== frozenContent(next))
    fail('approved data, scope, regime and start date cannot change.');
  if (previous.effectiveTo !== next.effectiveTo) {
    if (next.effectiveTo === undefined) fail('an end date cannot be removed.');
    else if (previous.effectiveTo !== undefined && next.effectiveTo > previous.effectiveTo)
      fail('an end date can only move earlier.');
  }
}
