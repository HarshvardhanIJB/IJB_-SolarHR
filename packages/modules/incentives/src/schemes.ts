import { and, asc, eq } from '@solarhr/db/orm';
import { incentiveSchemes } from '@solarhr/db';
import { ConflictError, NotFoundError, ValidationError, type ScopedSession } from '@solarhr/core';
import { ruleRepository, submitDraft } from '@solarhr/module-rules';
import type { RuleVersion } from '@solarhr/rules';
import { AUDIT, COUNTRY, SCHEME_CODE, packKeyOf } from './constants';
import { delegated, orgToday, requirePermission, trustedSession } from './context';
import { schemePack } from './packs';
import { incentivePermissions as p } from './permissions';
import {
  addDays,
  describeTerms,
  type CycleRule,
  type Kind,
  type SchemeTerms,
  type Step,
  KINDS,
} from './pure';
import { readTerms, schemeSpecSchema, specToValues, valuesToSpec, type SchemeSpec } from './spec';

export type SchemeRow = typeof incentiveSchemes.$inferSelect;

export interface SchemeVersion {
  id: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  status: 'draft' | 'approved' | 'retired';
  changeNote: string;
  words: Step[];
}

export interface SchemeListRow {
  id: string;
  code: string;
  name: string;
  kind: Kind;
  active: boolean;
  /** The version in force today, if any. */
  inForceFrom: string | null;
  /** A version waiting for approval. */
  pending: boolean;
}

const asKind = (value: string): Kind =>
  (KINDS as readonly string[]).includes(value) ? (value as Kind) : 'target';

async function versionsOf(s: ScopedSession, packKey: string): Promise<readonly RuleVersion[]> {
  return ruleRepository(trustedSession(s)).listVersions({ packKeys: [packKey] });
}

export async function schemeRow(s: ScopedSession, schemeId: string): Promise<SchemeRow> {
  const [row] = await s.tx
    .select()
    .from(incentiveSchemes)
    .where(and(eq(incentiveSchemes.orgId, s.actor.orgId), eq(incentiveSchemes.id, schemeId)));
  if (!row) throw new NotFoundError();
  return row;
}

export async function listSchemes(s: ScopedSession): Promise<SchemeListRow[]> {
  requirePermission(s, p['incentives.scheme.read']);
  const rows = await s.tx
    .select()
    .from(incentiveSchemes)
    .where(eq(incentiveSchemes.orgId, s.actor.orgId))
    .orderBy(asc(incentiveSchemes.name));
  const today = await orgToday(s.tx, s.actor.orgId);
  const out: SchemeListRow[] = [];
  for (const row of rows) {
    const versions = await versionsOf(s, row.packKey);
    const live = versions.find(
      (v) =>
        v.status === 'approved' &&
        v.effectiveFrom <= today &&
        (v.effectiveTo === undefined || v.effectiveTo >= today),
    );
    out.push({
      id: row.id,
      code: row.code,
      name: row.name,
      kind: asKind(row.kind),
      active: row.active,
      inForceFrom: live?.effectiveFrom ?? null,
      pending: versions.some((v) => v.status === 'draft'),
    });
  }
  return out;
}

function wordsOf(kind: Kind, version: RuleVersion): Step[] {
  try {
    return describeTerms(readTerms(kind, version.values));
  } catch {
    return [];
  }
}

export async function getScheme(s: ScopedSession, schemeId: string) {
  requirePermission(s, p['incentives.scheme.read']);
  const row = await schemeRow(s, schemeId);
  const kind = asKind(row.kind);
  const versions = await versionsOf(s, row.packKey);
  const list: SchemeVersion[] = [...versions]
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))
    .map((v) => ({
      id: v.id,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo ?? null,
      status: v.status,
      changeNote: v.changeNote,
      words: wordsOf(kind, v),
    }));
  const latest = [...versions]
    .filter((v) => v.status !== 'retired')
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0];
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    kind,
    description: row.description,
    active: row.active,
    versions: list,
    /** The latest version's values as a form, to start the next version from. */
    next: latest ? valuesToSpec(kind, latest.values) : null,
  };
}

/** The approved versions of a scheme as the dates its cycles run on. */
export async function cycleRules(s: ScopedSession, scheme: SchemeRow): Promise<CycleRule[]> {
  const kind = asKind(scheme.kind);
  const versions = await versionsOf(s, scheme.packKey);
  return versions
    .filter((v) => v.status === 'approved')
    .map((v) => {
      const terms = readTerms(kind, v.values);
      return {
        effectiveFrom: v.effectiveFrom,
        effectiveTo: v.effectiveTo ?? null,
        unit: terms.cycleUnit,
        anchor: terms.cycleAnchor,
      };
    });
}

/** The approved version in force on a date, as terms; null when none is. */
export async function termsOn(
  s: ScopedSession,
  scheme: SchemeRow,
  date: string,
): Promise<{ terms: SchemeTerms; versionId: string } | null> {
  const kind = asKind(scheme.kind);
  const versions = await versionsOf(s, scheme.packKey);
  const v = versions.find(
    (x) =>
      x.status === 'approved' &&
      x.effectiveFrom <= date &&
      (x.effectiveTo === undefined || x.effectiveTo >= date),
  );
  return v ? { terms: readTerms(kind, v.values), versionId: v.id } : null;
}

async function newVersionId(s: ScopedSession, packKey: string, from: string): Promise<string> {
  const repo = ruleRepository(trustedSession(s));
  for (let n = 0; ; n += 1) {
    const id = n === 0 ? `${packKey}.${from}` : `${packKey}.${from}.d${n}`;
    if ((await repo.getVersions([id])).length === 0) return id;
  }
}

/** Saves a draft version of a scheme's pack and sends it for approval (a rule change: another person approves). */
async function draftAndSubmit(
  s: ScopedSession,
  scheme: SchemeRow,
  input: { effectiveFrom: string; spec: SchemeSpec; changeNote: string },
): Promise<string> {
  const kind = asKind(scheme.kind);
  const values = specToValues(kind, input.spec);
  readTerms(kind, values);
  const existing = await versionsOf(s, scheme.packKey);
  const later = existing
    .filter((v) => v.status === 'approved' && v.effectiveFrom > input.effectiveFrom)
    .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0];
  const manager = delegated(s, ['rules.version.manage', 'rules.pack.read']);
  const version: RuleVersion = {
    id: await newVersionId(s, scheme.packKey, input.effectiveFrom),
    packKey: scheme.packKey,
    effectiveFrom: input.effectiveFrom,
    ...(later ? { effectiveTo: addDays(later.effectiveFrom, -1) } : {}),
    scope: { country: COUNTRY },
    status: 'draft',
    verified: false,
    source: 'incentives',
    changeNote: input.changeNote.slice(0, 500),
    values,
  };
  const { row } = await ruleRepository(manager).saveVersionRow(version, {
    submission: 'none',
    origin: 'edit',
  });
  await submitDraft(manager, row.id);
  return version.id;
}

export const newSchemeInput = schemeSpecSchema;

export interface CreateSchemeInput {
  code: string;
  name: string;
  kind: Kind;
  description?: string | undefined;
  effectiveFrom: string;
  spec: SchemeSpec;
}

/** Defines a scheme: its pack, and a first version waiting for a second person to approve. Needs `incentives.scheme.manage`. */
export async function createScheme(
  s: ScopedSession,
  input: CreateSchemeInput,
): Promise<{ id: string; versionId: string }> {
  requirePermission(s, p['incentives.scheme.manage']);
  if (!SCHEME_CODE.test(input.code)) throw new ValidationError('errors.incentives.schemeCode');
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120)
    throw new ValidationError('errors.incentives.schemeName');
  const [taken] = await s.tx
    .select({ id: incentiveSchemes.id })
    .from(incentiveSchemes)
    .where(and(eq(incentiveSchemes.orgId, s.actor.orgId), eq(incentiveSchemes.code, input.code)));
  if (taken) throw new ConflictError('errors.incentives.schemeExists');
  // The terms are checked before anything is written.
  readTerms(input.kind, specToValues(input.kind, input.spec));
  const manager = delegated(s, ['rules.version.manage', 'rules.pack.read']);
  await ruleRepository(manager).savePack(schemePack(input.kind, input.code, name));
  const [row] = await s.tx
    .insert(incentiveSchemes)
    .values({
      orgId: s.actor.orgId,
      code: input.code,
      name,
      kind: input.kind,
      packKey: packKeyOf(input.code),
      description: input.description?.trim() || null,
      createdBy: s.actor.userId,
      updatedBy: s.actor.userId,
    })
    .returning();
  const versionId = await draftAndSubmit(s, row!, {
    effectiveFrom: input.effectiveFrom,
    spec: input.spec,
    changeNote: 'First version',
  });
  await s.audit({
    action: 'incentives.scheme.create',
    entityType: AUDIT.scheme,
    entityId: row!.id,
    after: { code: input.code, kind: input.kind, versionId },
  });
  return { id: row!.id, versionId };
}

/** Proposes a new version from a date; another person approves it in the rules studio. Needs `incentives.scheme.manage`. */
export async function proposeVersion(
  s: ScopedSession,
  schemeId: string,
  input: { effectiveFrom: string; spec: SchemeSpec; changeNote: string },
): Promise<{ versionId: string }> {
  requirePermission(s, p['incentives.scheme.manage']);
  const row = await schemeRow(s, schemeId);
  if (input.changeNote.trim().length < 3) throw new ValidationError('errors.incentives.changeNote');
  const versionId = await draftAndSubmit(s, row, input);
  await s.audit({
    action: 'incentives.scheme.propose',
    entityType: AUDIT.scheme,
    entityId: row.id,
    after: { versionId, effectiveFrom: input.effectiveFrom },
  });
  return { versionId };
}
