import { inArray } from '@solarhr/db/orm';
import { ruleVersions } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import { diffPins, RulesError, type FieldValue, type Pin, type Scope } from '@solarhr/rules';
import { diffValues, type FieldChange } from './drafts';
import { rulesPermissions as p } from './permissions';
import { basePack, summariseRows, userNames, type VersionSummary } from './read';
import { getVersionRow, requirePermission, ruleRepository, type VersionRow } from './repository';
import { ruleVersionsResource } from './resources';

/*
 * Change log (RULE-08): what changed in a pack between two dates or two versions, and what
 * changed since a calculation was pinned.
 */

const groupKey = (r: VersionRow) =>
  `${r.packKey}|${r.scopeCountry}/${r.scopeState ?? '*'}/${r.scopeEntity ?? '*'}/${r.scopeGrade ?? '*'}|${r.regime ?? '-'}`;

export interface ChangeLogEntry {
  version: VersionSummary;
  /** The version it follows (the one it was copied from, else the previous in the same scope). */
  previous: { id: string; versionKey: string; effectiveFrom: string } | null;
  /** True for the first version in its scope with nothing before it. */
  initial: boolean;
  /** When it took effect in the book: approval time, else creation. */
  changedAt: string;
  changedByName: string | null;
  approvedByName: string | null;
  approvalRequestId: string | null;
  changes: FieldChange[];
}

export async function packChangeLog(
  s: ScopedSession,
  input: { packKey: string; from?: string | undefined; to?: string | undefined },
): Promise<ChangeLogEntry[]> {
  requirePermission(s, p['rules.pack.read']);
  const pack = await basePack(s, input.packKey);
  const rows = await s.list(ruleVersionsResource, {
    where: inArray(ruleVersions.packKey, [pack.key, `${pack.key}:regime`]),
    orderBy: [ruleVersions.effectiveFrom, ruleVersions.createdAt],
  });
  const live = rows.filter((r) => r.status !== 'draft');
  const byId = new Map(rows.map((r) => [r.id, r]));
  const order = (key: string) =>
    key.endsWith(':regime') ? ['regime'] : pack.fields.map((f) => f.name);
  const summaries = new Map((await summariseRows(s, live)).map((v) => [v.id, v]));
  const names = await userNames(
    s,
    live.map((r) => r.createdBy),
  );
  const entries: ChangeLogEntry[] = [];
  for (const row of live) {
    const when = row.approvedAt ?? row.createdAt;
    const day = when.toISOString().slice(0, 10);
    if (input.from && day < input.from) continue;
    if (input.to && day > input.to) continue;
    let previous = row.basedOnId ? byId.get(row.basedOnId) : undefined;
    if (!previous) {
      previous = live
        .filter(
          (r) =>
            r.id !== row.id && groupKey(r) === groupKey(row) && r.effectiveFrom < row.effectiveFrom,
        )
        .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
    }
    const initial = !previous;
    entries.push({
      version: summaries.get(row.id)!,
      previous: previous
        ? {
            id: previous.id,
            versionKey: previous.versionKey,
            effectiveFrom: previous.effectiveFrom,
          }
        : null,
      initial,
      changedAt: when.toISOString(),
      changedByName: row.createdBy ? (names.get(row.createdBy) ?? null) : null,
      approvedByName: summaries.get(row.id)!.approvedByName,
      approvalRequestId: row.approvalRequestId,
      changes: previous
        ? diffValues(
            previous.values as Record<string, FieldValue>,
            row.values as Record<string, FieldValue>,
            order(row.packKey),
          )
        : [],
    });
  }
  // Newest first; entries made in the same instant (a seed load) keep a stable order.
  return entries.sort((a, b) =>
    a.changedAt !== b.changedAt
      ? a.changedAt < b.changedAt
        ? 1
        : -1
      : a.version.versionKey < b.version.versionKey
        ? -1
        : 1,
  );
}

export interface VersionComparison {
  a: VersionSummary;
  b: VersionSummary;
  changes: FieldChange[];
  dates: { aFrom: string; aTo: string | null; bFrom: string; bTo: string | null };
}

/** Field-by-field difference between two versions of the same pack. */
export async function compareVersions(
  s: ScopedSession,
  aId: string,
  bId: string,
): Promise<VersionComparison> {
  requirePermission(s, p['rules.pack.read']);
  const [a, b] = [await getVersionRow(s, aId), await getVersionRow(s, bId)];
  if (a.packKey !== b.packKey)
    throw new RulesError('INVALID_ARGUMENT', 'Versions of different packs.');
  const pack = await basePack(s, a.packKey);
  const [sa, sb] = await summariseRows(s, [a, b]);
  return {
    a: sa!,
    b: sb!,
    changes: diffValues(
      a.values as Record<string, FieldValue>,
      b.values as Record<string, FieldValue>,
      a.packKey.endsWith(':regime') ? ['regime'] : pack.fields.map((f) => f.name),
    ),
    dates: {
      aFrom: a.effectiveFrom,
      aTo: a.effectiveTo,
      bFrom: b.effectiveFrom,
      bTo: b.effectiveTo,
    },
  };
}

export interface PinChange {
  packKey: string;
  label: string;
  /** Versions the pinned calculation used and the ones that apply now. */
  before: VersionSummary[];
  after: VersionSummary[];
  changes: FieldChange[];
}

/**
 * What changed since a calculation was pinned: for the same scope on `asOf`, which packs now
 * resolve to different versions than the pin names (built on the engine's `diffPins`), with the
 * field differences. Packs that no longer resolve are listed with an empty `after`.
 */
export async function whatChangedSince(
  s: ScopedSession,
  pin: Pin,
  input: { scope: Scope; asOf: string },
): Promise<PinChange[]> {
  requirePermission(s, p['rules.pack.read']);
  const book = await ruleRepository(s).loadRuleBook();
  const pinned = pin.versionIds.map((id) => book.version(id));
  const bases = [...new Set(pinned.map((v) => v.packKey.replace(/:regime$/, '')))];
  const session = book.session();
  const missing: string[] = [];
  for (const key of bases) {
    try {
      session.resolve(key, { date: input.asOf, scope: input.scope });
    } catch (error) {
      if (!(
        error instanceof RulesError &&
        (error.code === 'NO_RULE' || error.code === 'NO_REGIME')
      ))
        throw error;
      missing.push(key);
    }
  }
  const current = session.pin();
  const stillPinned = pin.versionIds.filter(
    (id) => !missing.includes(book.version(id).packKey.replace(/:regime$/, '')),
  );
  const differences = diffPins(book, { versionIds: stillPinned }, current);
  for (const key of missing) {
    differences.push({
      packKey: key,
      onlyInA: pin.versionIds.filter(
        (id) => book.version(id).packKey.replace(/:regime$/, '') === key,
      ),
      onlyInB: [],
    });
  }
  const keys = [...new Set(differences.flatMap((d) => [...d.onlyInA, ...d.onlyInB]))];
  const rows = keys.length
    ? await s.list(ruleVersionsResource, { where: inArray(ruleVersions.versionKey, keys) })
    : [];
  const summaries = new Map((await summariseRows(s, rows)).map((v) => [v.versionKey, v]));
  const labels = new Map(book.packs().map((x) => [x.key, x.label]));
  return differences.map((d) => {
    const before = d.onlyInA.map((k) => summaries.get(k)).filter((v) => !!v);
    const after = d.onlyInB.map((k) => summaries.get(k)).filter((v) => !!v);
    const changes: FieldChange[] = [];
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      const a = before[i] ? rows.find((r) => r.versionKey === before[i]!.versionKey) : undefined;
      const b = after[i] ? rows.find((r) => r.versionKey === after[i]!.versionKey) : undefined;
      changes.push(
        ...diffValues(
          a ? (a.values as Record<string, FieldValue>) : null,
          b ? (b.values as Record<string, FieldValue>) : {},
        ),
      );
    }
    return {
      packKey: d.packKey,
      label: labels.get(d.packKey.replace(/:regime$/, '')) ?? d.packKey,
      before: before as VersionSummary[],
      after: after as VersionSummary[],
      changes,
    };
  });
}
