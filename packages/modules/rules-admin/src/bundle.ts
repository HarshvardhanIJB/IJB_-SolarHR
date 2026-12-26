import { createHash } from 'node:crypto';
import { and, eq, inArray } from '@solarhr/db/orm';
import { ruleFieldProvenance, rulePacks, ruleVersions } from '@solarhr/db';
import { type ScopedSession } from '@solarhr/core';
import {
  BUNDLE_FORMAT,
  parseBundle,
  RuleBook,
  RulesError,
  serializeBundle,
  stableStringify,
  type PackDefinition,
  type RuleVersion,
} from '@solarhr/rules';
import { statesValue, type FieldProvenance } from '@solarhr/rules/packs';
import { validateVersion } from './drafts';
import type { FieldIssue } from './errors';
import { rulesPermissions as p } from './permissions';
import { requirePermission, rowToVersion, ruleRepository, type VersionRow } from './repository';
import { rulePacksResource, ruleVersionsResource } from './resources';
import { draftConfidence, importedSources, mergeSources, type StoredSource } from './sources';

/*
 * Pack files (RULE-04). A file is the engine's `solarhr.rules/1` bundle (packs and versions)
 * plus, beside it, the provenance of each field. Importing validates everything, writes nothing
 * if anything is wrong, and lands every version as a DRAFT: it goes through the same approval as
 * any change, and no verification is carried over from the file.
 */

export const FILE_FORMAT = 'solarhr.rules.file/1';

interface FileProvenance extends FieldProvenance {
  /** For readers only: what the exporting system had recorded. Never imported. */
  verification?: { state: string; by: string | null; at: string | null; note: string | null };
}

export interface RulesFile {
  format: typeof FILE_FORMAT;
  exportedAt: string;
  bundle: unknown;
  provenance: Record<string, Record<string, FileProvenance>>;
}

export interface ExportResult {
  fileName: string;
  json: string;
  packs: number;
  versions: number;
}

/** One file with the packs, all their versions and the provenance of every field. */
export async function exportPackFile(
  s: ScopedSession,
  input: { packKeys?: string[] | undefined; includeDrafts?: boolean | undefined } = {},
): Promise<ExportResult> {
  requirePermission(s, p['rules.pack.read']);
  const packRows = await s.list(rulePacksResource, {
    where: input.packKeys ? inArray(rulePacks.key, input.packKeys) : undefined,
    orderBy: [rulePacks.key],
  });
  const keys = packRows.flatMap((r) => [r.key, `${r.key}:regime`]);
  const rows = keys.length
    ? await s.list(ruleVersionsResource, {
        where: inArray(ruleVersions.packKey, keys),
        orderBy: [ruleVersions.packKey, ruleVersions.effectiveFrom],
      })
    : [];
  const wanted = rows.filter((r) => input.includeDrafts || r.status !== 'draft');
  const provenanceRows = wanted.length
    ? await s.tx
        .select()
        .from(ruleFieldProvenance)
        .where(
          and(
            eq(ruleFieldProvenance.orgId, s.actor.orgId),
            inArray(
              ruleFieldProvenance.versionId,
              wanted.map((r) => r.id),
            ),
          ),
        )
    : [];
  const keyById = new Map(wanted.map((r) => [r.id, r.versionKey]));
  const provenance: RulesFile['provenance'] = {};
  for (const row of provenanceRows) {
    const key = keyById.get(row.versionId)!;
    (provenance[key] ??= {})[row.field] = {
      sources: row.sources as FieldProvenance['sources'],
      confidence: row.confidence as FieldProvenance['confidence'],
      review: row.review,
      ...(row.note ? { note: row.note } : {}),
      verification: {
        state: row.verification,
        by: row.verifiedBy,
        at: row.verifiedAt ? row.verifiedAt.toISOString() : null,
        note: row.verificationNote,
      },
    };
  }
  const packs = packRows.map((r) => r.definition as PackDefinition);
  const versions = wanted.map(rowToVersion);
  const file = {
    format: FILE_FORMAT,
    exportedAt: new Date().toISOString(),
    bundle: JSON.parse(serializeBundle(packs, versions)) as unknown,
    provenance,
  };
  await s.audit({
    action: 'rules.pack.export',
    entityType: 'rules.pack',
    entityId: s.actor.orgId,
    metadata: { packs: packs.length, versions: versions.length },
  });
  const stamp = new Date().toISOString().slice(0, 10);
  return {
    fileName: `rules-${packs.length === 1 ? packs[0]!.key : 'packs'}-${stamp}.json`,
    json: stableStringify(file),
    packs: packs.length,
    versions: versions.length,
  };
}

export interface ImportedVersion {
  versionKey: string;
  packKey: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  scope: RuleVersion['scope'];
  /** `draft`: will land (or landed) as a draft; `unchanged`: already stored with the same content. */
  action: 'draft' | 'unchanged';
  /** The id it lands under when the file's id is taken by a different version. */
  newKey: string;
  /** Row id of the draft, once imported. */
  draftId?: string;
  correction: boolean;
}

export interface ImportReport {
  ok: boolean;
  committed: boolean;
  fileSha256: string;
  errors: Array<{ versionKey?: string; packKey?: string; issue: FieldIssue }>;
  packs: Array<{ key: string; action: 'new' | 'same' }>;
  versions: ImportedVersion[];
}

const issue = (code: string, message: string, field = '_file'): FieldIssue => ({
  field,
  code,
  message,
});

function sameContent(a: RuleVersion, b: RuleVersion): boolean {
  const pick = (v: RuleVersion) =>
    stableStringify({
      packKey: v.packKey,
      effectiveFrom: v.effectiveFrom,
      effectiveTo: v.effectiveTo,
      scope: v.scope,
      regime: v.regime,
      values: v.values,
    });
  return pick(a) === pick(b);
}

const groupOf = (v: Pick<RuleVersion, 'packKey' | 'scope' | 'regime'>) =>
  `${v.packKey}|${v.scope.country}/${v.scope.state ?? '*'}/${v.scope.entity ?? '*'}/${v.scope.grade ?? '*'}|${v.regime ?? '-'}`;

/**
 * Validates a pack file completely and, with `commit`, stores its versions as drafts (and any
 * pack the org does not have yet). Nothing is stored unless the whole file is valid.
 */
export async function importPackFile(
  s: ScopedSession,
  input: { json: string; commit: boolean },
): Promise<ImportReport> {
  requirePermission(s, p['rules.version.manage']);
  const report: ImportReport = {
    ok: false,
    committed: false,
    fileSha256: createHash('sha256').update(input.json).digest('hex'),
    errors: [],
    packs: [],
    versions: [],
  };
  const fail = (
    code: string,
    message: string,
    extra: { versionKey?: string; packKey?: string } = {},
    field = '_file',
  ) => {
    report.errors.push({ ...extra, issue: issue(code, message, field) });
  };
  if (input.json.length > 12_000_000) {
    fail('tooLarge', 'The file is larger than 12 MB.');
    return report;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(input.json);
  } catch {
    fail('notJson', 'The file is not valid JSON.');
    return report;
  }
  const wrapper = raw as Partial<RulesFile> | null;
  const isWrapped = !!wrapper && typeof wrapper === 'object' && wrapper.format === FILE_FORMAT;
  const bundleRaw = isWrapped ? wrapper.bundle : raw;
  const provenance = (isWrapped ? wrapper.provenance : undefined) ?? {};
  let bundle: ReturnType<typeof parseBundle>;
  try {
    bundle = parseBundle(JSON.stringify(bundleRaw));
  } catch (error) {
    fail('badBundle', error instanceof RulesError ? error.message : 'Not a rules bundle.');
    return report;
  }
  if ((bundleRaw as { format?: string } | null)?.format !== BUNDLE_FORMAT) {
    fail('badBundle', 'Unknown file format.');
    return report;
  }

  const repo = ruleRepository(s);
  const storedPackRows = await s.list(rulePacksResource);
  const storedPacks = new Map(storedPackRows.map((r) => [r.key, r.definition as PackDefinition]));
  const newPacks: PackDefinition[] = [];
  for (const pack of bundle.packs) {
    const stored = storedPacks.get(pack.key);
    if (!stored) {
      newPacks.push(pack);
      report.packs.push({ key: pack.key, action: 'new' });
    } else if (stableStringify(stored) !== stableStringify(pack)) {
      fail(
        'packDiffers',
        `Pack "${pack.key}" has a different shape from the stored pack; use a new pack key.`,
        { packKey: pack.key },
      );
    } else report.packs.push({ key: pack.key, action: 'same' });
  }
  if (report.errors.length > 0) return report;

  const existingRows = await s.list(ruleVersionsResource);
  const existing = existingRows.map((r) => ({ row: r, version: rowToVersion(r) }));
  const taken = new Set(existingRows.map((r) => r.versionKey));
  const approvedRetired = existing.filter((e) => e.row.status !== 'draft').map((e) => e.version);
  let book: RuleBook;
  try {
    book = RuleBook.create({
      packs: [...storedPacks.values(), ...newPacks],
      versions: approvedRetired,
    });
  } catch (error) {
    fail('bookInvalid', error instanceof Error ? error.message : 'Stored rules are invalid.');
    return report;
  }

  const planned: Array<{
    version: RuleVersion;
    entry: ImportedVersion;
    base: VersionRow | undefined;
  }> = [];
  const used = new Set<string>();
  for (const incoming of bundle.versions) {
    const twin = existing.find((e) =>
      e.version.id === incoming.id
        ? sameContent(e.version, incoming)
        : sameContent(e.version, incoming) && e.row.status !== 'retired',
    );
    const effectiveTo = incoming.effectiveTo ?? null;
    if (twin) {
      report.versions.push({
        versionKey: incoming.id,
        packKey: incoming.packKey,
        effectiveFrom: incoming.effectiveFrom,
        effectiveTo,
        scope: incoming.scope,
        action: 'unchanged',
        newKey: twin.version.id,
        correction: false,
      });
      continue;
    }
    let newKey = incoming.id;
    for (let n = 1; taken.has(newKey) || used.has(newKey); n++) newKey = `${incoming.id}.imp${n}`;
    used.add(newKey);
    const sameStart = existing.find(
      (e) =>
        e.row.status === 'approved' &&
        groupOf(e.version) === groupOf(incoming) &&
        e.version.effectiveFrom === incoming.effectiveFrom,
    );
    const earlier = existing
      .filter(
        (e) =>
          e.row.status !== 'draft' &&
          groupOf(e.version) === groupOf(incoming) &&
          e.version.effectiveFrom < incoming.effectiveFrom,
      )
      .sort((a, b) => (a.version.effectiveFrom < b.version.effectiveFrom ? 1 : -1))[0];
    const version: RuleVersion = { ...incoming, id: newKey, status: 'draft', verified: false };
    const entry: ImportedVersion = {
      versionKey: incoming.id,
      packKey: incoming.packKey,
      effectiveFrom: incoming.effectiveFrom,
      effectiveTo,
      scope: incoming.scope,
      action: 'draft',
      newKey,
      correction: !!sameStart,
    };
    // Shape, formulas and tables are checked with positions; dates are settled at approval.
    const found = await validateVersion(s, version, { book, dataOnly: true });
    for (const f of found)
      report.errors.push({ versionKey: incoming.id, packKey: incoming.packKey, issue: f });
    planned.push({ version, entry, base: sameStart?.row ?? earlier?.row });
    report.versions.push(entry);
  }
  if (report.errors.length > 0) return report;
  report.ok = true;
  if (!input.commit) return report;

  for (const pack of newPacks) await repo.savePack(pack);
  for (const { version, entry, base } of planned) {
    const { row } = await repo.saveVersionRow(version, {
      submission: 'none',
      origin: 'bundle',
      basedOnId: base?.id ?? null,
      replacesBase: entry.correction,
    });
    entry.draftId = row.id;
    const detail = provenance[entry.versionKey] ?? {};
    const rowsOf = (versionId: string) =>
      s.tx
        .select()
        .from(ruleFieldProvenance)
        .where(
          and(
            eq(ruleFieldProvenance.orgId, s.actor.orgId),
            eq(ruleFieldProvenance.versionId, versionId),
          ),
        );
    const mine = new Map((await rowsOf(row.id)).map((r) => [r.field, r]));
    const earlier = new Map((base ? await rowsOf(base.id) : []).map((r) => [r.field, r.valueHash]));
    for (const [field, value] of Object.entries(detail)) {
      const seeded = version.values[field];
      const current = mine.get(field);
      if (!seeded || !current) continue;
      const unchanged = current.valueHash === earlier.get(field);
      const asked = (['assumed', 'secondary_only', 'primary_confirmed'] as const).find(
        (c) => c === value.confidence,
      );
      await s.tx
        .update(ruleFieldProvenance)
        .set({
          // A file that names no sources leaves the stored ones, and one that does cannot
          // take off or rewrite a citation that still speaks for the value.
          ...(value.sources
            ? {
                sources: mergeSources(
                  current.sources as StoredSource[],
                  importedSources(value.sources),
                  (cited) => unchanged || statesValue(cited.states, seeded),
                ) as unknown as object,
              }
            : {}),
          confidence: draftConfidence(
            asked,
            current.confidence as FieldProvenance['confidence'],
            unchanged,
          ),
          review: String(value.review ?? '').slice(0, 1000),
          note: value.note ? String(value.note).slice(0, 1000) : null,
        })
        .where(
          and(
            eq(ruleFieldProvenance.orgId, s.actor.orgId),
            eq(ruleFieldProvenance.versionId, row.id),
            eq(ruleFieldProvenance.field, field),
          ),
        );
    }
  }
  await s.audit({
    action: 'rules.pack.import',
    entityType: 'rules.pack',
    entityId: s.actor.orgId,
    metadata: {
      fileSha256: report.fileSha256,
      packsAdded: newPacks.length,
      drafts: planned.length,
      unchanged: report.versions.length - planned.length,
    },
  });
  report.committed = true;
  return report;
}
