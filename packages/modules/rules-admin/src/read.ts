import { and, asc, desc, eq, inArray, sql } from '@solarhr/db/orm';
import { approvalRequests, ruleFieldProvenance, rulePacks, ruleVersions, users } from '@solarhr/db';
import { NotFoundError, type ScopedSession } from '@solarhr/core';
import {
  RulesError,
  type FieldValue,
  type PackDefinition,
  type Regime,
  type Scope,
} from '@solarhr/rules';
import { citationFits, statesValue, type FieldProvenance } from '@solarhr/rules/packs';
import {
  getVersionRow,
  requirePermission,
  ruleRepository,
  rowToVersion,
  type VersionRow,
} from './repository';
import { rulesPermissions as p } from './permissions';
import { rulePacksResource as packResource, ruleVersionsResource } from './resources';
import { ENTITY_TYPE } from './constants';

/*
 * Read side of the rules studio: packs with the version in force on a date and scope, the
 * timeline of versions, and one version with the source, confidence and sign-off of each field.
 */

export type Verification = 'unverified' | 'verified';

export interface FieldState {
  field: string;
  label: string | null;
  kind: FieldValue['kind'];
  value: FieldValue;
  /** `forValue`: the cited text states the figure held now, for this place and these dates. */
  sources: (FieldProvenance['sources'][number] & { forValue: boolean })[];
  confidence: FieldProvenance['confidence'];
  review: string;
  note: string | null;
  verification: Verification;
  verifiedBy: string | null;
  verifiedByName: string | null;
  verifiedAt: string | null;
  verificationNote: string | null;
  enteredBy: string | null;
  enteredByName: string | null;
}

export interface VersionSummary {
  id: string;
  versionKey: string;
  packKey: string;
  scope: Scope;
  regime: Regime | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'draft' | 'approved' | 'retired';
  submission: 'none' | 'pending' | 'sent_back' | 'rejected';
  verified: boolean;
  origin: string;
  changeNote: string;
  createdAt: string;
  createdByName: string | null;
  approvedAt: string | null;
  approvedByName: string | null;
  approvalRequestId: string | null;
  basedOnId: string | null;
  replacesBase: boolean;
}

export interface VersionDetail extends VersionSummary {
  source: string;
  fields: FieldState[];
  unverifiedCount: number;
  /** The open (or last) approval request of this version, for the screens that link to it. */
  request: { id: string; status: string; makerId: string } | null;
}

export async function userNames(
  s: ScopedSession,
  ids: readonly (string | null | undefined)[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (unique.length === 0) return new Map();
  const rows = await s.tx
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.orgId, s.actor.orgId), inArray(users.id, unique)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

function summarise(row: VersionRow, names: Map<string, string>): VersionSummary {
  return {
    id: row.id,
    versionKey: row.versionKey,
    packKey: row.packKey,
    scope: rowToVersion(row).scope,
    regime: (row.regime as Regime | null) ?? null,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    status: row.status,
    submission: row.submission,
    verified: row.verified,
    origin: row.origin,
    changeNote: row.changeNote,
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdBy ? (names.get(row.createdBy) ?? null) : null,
    approvedAt: row.approvedAt ? row.approvedAt.toISOString() : null,
    approvedByName: row.approvedBy ? (names.get(row.approvedBy) ?? null) : null,
    approvalRequestId: row.approvalRequestId,
    basedOnId: row.basedOnId,
    replacesBase: row.replacesBase,
  };
}

export async function summariseRows(
  s: ScopedSession,
  rows: readonly VersionRow[],
): Promise<VersionSummary[]> {
  const names = await userNames(
    s,
    rows.flatMap((r) => [r.createdBy, r.approvedBy]),
  );
  return rows.map((r) => summarise(r, names));
}

export async function basePack(s: ScopedSession, key: string): Promise<PackDefinition> {
  const [row] = await s.list(packResource, {
    where: eq(rulePacks.key, key.replace(/:regime$/, '')),
    limit: 1,
  });
  if (!row) throw new NotFoundError('errors.rules.notFound');
  return row.definition as PackDefinition;
}

/** One version with every field's value, source, confidence and sign-off state. */
export async function getVersionDetail(s: ScopedSession, id: string): Promise<VersionDetail> {
  requirePermission(s, p['rules.pack.read']);
  const row = await getVersionRow(s, id);
  const pack = await basePack(s, row.packKey);
  const provenance = await s.tx
    .select()
    .from(ruleFieldProvenance)
    .where(
      and(eq(ruleFieldProvenance.orgId, s.actor.orgId), eq(ruleFieldProvenance.versionId, row.id)),
    );
  const byField = new Map(provenance.map((r) => [r.field, r]));
  const names = await userNames(s, [
    row.createdBy,
    row.approvedBy,
    ...provenance.flatMap((r) => [r.verifiedBy, r.enteredBy]),
  ]);
  const specs = row.packKey.endsWith(':regime')
    ? [{ name: 'regime', label: 'Regime' }]
    : pack.fields.map((f) => ({ name: f.name, label: f.label ?? null }));
  const values = row.values as Record<string, FieldValue>;
  const version = rowToVersion(row);
  const fields: FieldState[] = specs
    .filter((spec) => values[spec.name] !== undefined)
    .map((spec) => {
      const prov = byField.get(spec.name);
      const value = values[spec.name]!;
      return {
        field: spec.name,
        label: spec.label ?? null,
        kind: value.kind,
        value,
        sources: ((prov?.sources ?? []) as FieldProvenance['sources']).map((source) => ({
          ...source,
          forValue: statesValue(source.states, value) && citationFits(source.applies, version),
        })),
        confidence: (prov?.confidence ?? 'assumed') as FieldProvenance['confidence'],
        review: prov?.review ?? '',
        note: prov?.note ?? null,
        verification: prov?.verification ?? 'unverified',
        verifiedBy: prov?.verifiedBy ?? null,
        verifiedByName: prov?.verifiedBy ? (names.get(prov.verifiedBy) ?? null) : null,
        verifiedAt: prov?.verifiedAt ? prov.verifiedAt.toISOString() : null,
        verificationNote: prov?.verificationNote ?? null,
        enteredBy: prov?.enteredBy ?? null,
        enteredByName: prov?.enteredBy ? (names.get(prov.enteredBy) ?? null) : null,
      };
    });
  const [request] = await s.tx
    .select({
      id: approvalRequests.id,
      status: approvalRequests.status,
      makerId: approvalRequests.makerId,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.orgId, s.actor.orgId),
        eq(approvalRequests.entityType, ENTITY_TYPE),
        eq(approvalRequests.entityId, row.id),
      ),
    )
    .orderBy(desc(approvalRequests.submittedAt))
    .limit(1);
  return {
    ...summarise(row, names),
    source: row.source,
    fields,
    unverifiedCount: fields.filter((f) => f.verification !== 'verified').length,
    request: request ?? null,
  };
}

export interface ResolveView {
  asOf: string;
  scope: Scope;
  /** The version that applies, or null when none does (see `reason`). */
  version: VersionSummary | null;
  reason: 'no_rule' | 'no_regime' | null;
  regime: Regime | null;
}

/** Which version applies to a pack on a date for a scope. Never throws for "no rule". */
export async function resolveAsOf(
  s: ScopedSession,
  packKey: string,
  asOf: string,
  scope: Scope,
): Promise<ResolveView> {
  const book = await ruleRepository(s).loadRuleBook();
  try {
    const r = book.resolve(packKey, { date: asOf, scope });
    const [row] = await s.list(ruleVersionsResource, {
      where: eq(ruleVersions.versionKey, r.versionId),
      limit: 1,
    });
    const [summary] = row ? await summariseRows(s, [row]) : [];
    return { asOf, scope, version: summary ?? null, reason: null, regime: r.regime ?? null };
  } catch (error) {
    if (error instanceof RulesError && (error.code === 'NO_RULE' || error.code === 'NO_REGIME')) {
      return {
        asOf,
        scope,
        version: null,
        reason: error.code === 'NO_RULE' ? 'no_rule' : 'no_regime',
        regime: null,
      };
    }
    throw error;
  }
}

export interface PackListItem {
  key: string;
  label: string;
  description: string | null;
  regimeAware: boolean;
  fieldCount: number;
  versionCount: number;
  draftCount: number;
  /** The version in force for the chosen date and scope. */
  current: (VersionSummary & { unverifiedCount: number }) | null;
  reason: ResolveView['reason'];
  /** Unverified values across the versions in force (the regime selector included). */
  unverified: number;
  status: 'verified' | 'unverified' | 'no_rule';
}

/** Packs with the version in force and a count of values still to verify. */
export async function listPackItems(
  s: ScopedSession,
  asOf: string,
  scope: Scope,
): Promise<PackListItem[]> {
  requirePermission(s, p['rules.pack.read']);
  const repo = ruleRepository(s);
  const book = await repo.loadRuleBook();
  const packRows = await s.list(packResource, { orderBy: [asc(rulePacks.key)] });
  const versionRows = await s.list(ruleVersionsResource);
  const counts = await s.tx
    .select({
      versionId: ruleFieldProvenance.versionId,
      unverified: sql<number>`count(*) filter (where ${ruleFieldProvenance.verification} <> 'verified')::int`,
    })
    .from(ruleFieldProvenance)
    .where(eq(ruleFieldProvenance.orgId, s.actor.orgId))
    .groupBy(ruleFieldProvenance.versionId);
  const unverifiedById = new Map(counts.map((c) => [c.versionId, c.unverified]));
  const rowByKey = new Map(versionRows.map((r) => [r.versionKey, r]));
  const names = await userNames(
    s,
    versionRows.flatMap((r) => [r.createdBy, r.approvedBy]),
  );
  return packRows.map((pack) => {
    const own = versionRows.filter((r) => r.packKey === pack.key);
    const selector = versionRows.filter((r) => r.packKey === `${pack.key}:regime`);
    let current: PackListItem['current'] = null;
    let reason: PackListItem['reason'] = null;
    let unverified = 0;
    let status: PackListItem['status'] = 'no_rule';
    try {
      const r = book.resolve(pack.key, { date: asOf, scope });
      const row = rowByKey.get(r.versionId);
      if (row) {
        const count = unverifiedById.get(row.id) ?? 0;
        current = { ...summarise(row, names), unverifiedCount: count };
        unverified = count;
      }
      for (const id of r.versionIds) {
        const used = rowByKey.get(id);
        if (used && used.id !== row?.id) unverified += unverifiedById.get(used.id) ?? 0;
      }
      status = r.versionIds.every((id) => rowByKey.get(id)?.verified) ? 'verified' : 'unverified';
    } catch (error) {
      if (!(
        error instanceof RulesError &&
        (error.code === 'NO_RULE' || error.code === 'NO_REGIME')
      ))
        throw error;
      reason = error.code === 'NO_RULE' ? 'no_rule' : 'no_regime';
    }
    return {
      key: pack.key,
      label: pack.label,
      description: pack.description,
      regimeAware: pack.regimeAware,
      fieldCount: (pack.definition as PackDefinition).fields.length,
      versionCount: own.filter((r) => r.status !== 'draft').length + selector.length,
      draftCount: own.concat(selector).filter((r) => r.status === 'draft').length,
      current,
      reason,
      unverified,
      status,
    };
  });
}

export interface PackView {
  pack: PackDefinition;
  asOf: string;
  scope: Scope;
  resolved: ResolveView;
  /** Every version of the pack (and its regime selector), oldest start first. */
  versions: VersionSummary[];
}

export async function getPackView(
  s: ScopedSession,
  key: string,
  asOf: string,
  scope: Scope,
): Promise<PackView> {
  requirePermission(s, p['rules.pack.read']);
  const pack = await basePack(s, key);
  const rows = await s.list(ruleVersionsResource, {
    where: inArray(ruleVersions.packKey, [pack.key, `${pack.key}:regime`]),
    orderBy: [ruleVersions.effectiveFrom, ruleVersions.versionKey],
  });
  return {
    pack,
    asOf,
    scope,
    resolved: await resolveAsOf(s, pack.key, asOf, scope),
    versions: await summariseRows(s, rows),
  };
}

export interface RegimeRow {
  state: string | null;
  regime: Regime | null;
  versionId: string | null;
}

/** For a regime-aware pack: which regime applies on a date for the country and each state with a selector. */
export async function regimeByState(
  s: ScopedSession,
  key: string,
  asOf: string,
): Promise<RegimeRow[]> {
  requirePermission(s, p['rules.pack.read']);
  const pack = await basePack(s, key);
  if (!pack.regimeAware) return [];
  const rows = await s.list(ruleVersionsResource, {
    where: eq(ruleVersions.packKey, `${pack.key}:regime`),
  });
  const states = [...new Set(rows.map((r) => r.scopeState))].sort((a, b) =>
    a === b ? 0 : a === null ? -1 : b === null ? 1 : a.localeCompare(b),
  );
  const book = await ruleRepository(s).loadRuleBook();
  const rowByKey = new Map(rows.map((r) => [r.versionKey, r.id]));
  const out: RegimeRow[] = [];
  for (const state of states) {
    const scope: Scope = { country: 'IN', ...(state ? { state } : {}) };
    try {
      const r = book.resolve(`${pack.key}:regime`, { date: asOf, scope });
      out.push({
        state,
        regime: (r.text('regime') as Regime) ?? null,
        versionId: rowByKey.get(r.versionId) ?? null,
      });
    } catch (error) {
      if (!(error instanceof RulesError)) throw error;
      out.push({ state, regime: null, versionId: null });
    }
  }
  return out;
}
