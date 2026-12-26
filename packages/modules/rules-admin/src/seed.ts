import { and, eq, inArray, sql } from '@solarhr/db/orm';
import {
  rulePacks,
  ruleFieldProvenance,
  ruleRevisions,
  ruleVersions,
  type Database,
  type Executor,
} from '@solarhr/db';
import {
  createReferenceContext,
  defineReferenceData,
  systemActor,
  writeAudit,
  type ReferenceContext,
} from '@solarhr/core';
import {
  findOverlaps,
  parseBundle,
  RuleBook,
  serializeBundle,
  stableStringify,
  type FieldValue,
  type RuleVersion,
} from '@solarhr/rules';
import {
  STATUTORY_PROVENANCE,
  SUPERSEDED_PACK_DEFINITIONS,
  statutoryBundleJson,
  type FieldProvenance,
} from '@solarhr/rules/packs';
import { isPersonSource, type StoredSource } from './sources';
import { hashValue, rowToVersion, versionColumns } from './repository';

/*
 * Loads the statutory packs (WP-31) into an org's database, from `statutoryBundleJson()` and
 * `STATUTORY_PROVENANCE`. Idempotent and safe to repeat after the packs are upgraded in code:
 *
 *  - a pack that is already stored is left alone (a changed shape needs a new pack key);
 *  - a version that is already stored is never touched, whatever the code now says, because
 *    someone may have changed or verified it since (the ids whose seed data differs are
 *    reported);
 *  - a version that is not stored yet arrives approved and UNVERIFIED, with every field's
 *    provenance (sources, confidence, what to confirm). Nothing arrives verified;
 *  - once per site, the provenance of stored versions nobody has touched is brought up to the
 *    shipped one (`refreshProvenance`), so citations read later reach it.
 */

export interface SeedSummary {
  packsAdded: number;
  versionsAdded: number;
  versionsKept: number;
  /** Stored versions whose seed values in code differ from what is stored (left unchanged). */
  versionsDiffering: string[];
  /** Shipped versions left out because an approved version on the site covers the same dates. */
  versionsOverlapping: string[];
  /** Stored packs whose definition in code differs from what is stored (left unchanged). */
  packsDiffering: string[];
  /** Stored packs still identical to an earlier shipped definition, upgraded to the current one. */
  packsUpgraded: string[];
  provenanceAdded: number;
  provenanceUpdated: number;
  /** Stored versions whose values differ from the shipped ones: their provenance was left. */
  provenanceRefused: string[];
}

/** Earlier shipped definitions of a pack, in the stored (bundle) form. */
function superseded(key: string) {
  const list = SUPERSEDED_PACK_DEFINITIONS[key] ?? [];
  return list.length ? parseBundle(serializeBundle([...list], [])).packs : [];
}

const defaultProvenance: FieldProvenance = {
  sources: [],
  confidence: 'assumed',
  review: 'Confirm this value against the source.',
};

/**
 * `ctx` records each pack (`rules:pack:<key>`) and version (`rules:rule-version:<id>`) in the
 * reference ledger; a key the ledger has is not added again. Without one (tests, the demo seed)
 * a demo-mode context on `tx` is used.
 */
export async function seedStatutoryRules(
  tx: Executor,
  orgId: string,
  context?: ReferenceContext,
): Promise<SeedSummary> {
  const ctx =
    context ??
    (await createReferenceContext(tx as unknown as Database, orgId, 'rules', { mode: 'demo' })).ctx;
  const bundle = parseBundle(statutoryBundleJson());
  // Everything the code ships must be a valid book before any of it is stored.
  RuleBook.create({ packs: bundle.packs, versions: bundle.versions });

  const summary: SeedSummary = {
    packsAdded: 0,
    versionsAdded: 0,
    versionsKept: 0,
    versionsDiffering: [],
    versionsOverlapping: [],
    packsDiffering: [],
    packsUpgraded: [],
    provenanceAdded: 0,
    provenanceUpdated: 0,
    provenanceRefused: [],
  };

  const storedPacks = new Map(
    (await tx.select().from(rulePacks).where(eq(rulePacks.orgId, orgId))).map((r) => [r.key, r]),
  );
  for (const pack of bundle.packs) {
    const stored = storedPacks.get(pack.key);
    if (stored) {
      await ctx.once(`rules:pack:${pack.key}`, async () => false);
      if (stableStringify(stored.definition) === stableStringify(pack)) continue;
      // Still exactly an earlier shipped default (nobody changed it): upgrade to the current one.
      // Demo only: a real site never has a stored definition changed by a release; a changed
      // shipped definition reaches it as a numbered reference change that adds a version.
      const earlier = ctx.demo ? superseded(pack.key) : [];
      if (earlier.some((d) => stableStringify(d) === stableStringify(stored.definition))) {
        await tx
          .update(rulePacks)
          .set({ definition: pack, label: pack.label, description: pack.description ?? null })
          .where(and(eq(rulePacks.orgId, orgId), eq(rulePacks.key, pack.key)));
        await writeAudit(tx, systemActor(orgId), {
          action: 'rules.pack.upgraded',
          entityType: 'rules.pack',
          entityId: pack.key,
          metadata: { reason: 'stored definition was the earlier shipped default' },
        });
        summary.packsUpgraded.push(pack.key);
        continue;
      }
      summary.packsDiffering.push(pack.key);
      continue;
    }
    await ctx.once(`rules:pack:${pack.key}`, async () => {
      await tx.insert(rulePacks).values({
        orgId,
        key: pack.key,
        label: pack.label,
        description: pack.description ?? null,
        regimeAware: pack.regimeAware,
        definition: pack,
      });
      summary.packsAdded += 1;
    });
  }

  const storedVersions = new Map(
    (await tx.select().from(ruleVersions).where(eq(ruleVersions.orgId, orgId))).map((r) => [
      r.versionKey,
      r,
    ]),
  );
  const approvedStored = [...storedVersions.values()]
    .filter((r) => r.status === 'approved')
    .map((r) => rowToVersion(r));
  for (const version of bundle.versions) {
    const stored = storedVersions.get(version.id);
    if (stored) {
      await ctx.once(`rules:rule-version:${version.id}`, async () => false);
      summary.versionsKept += 1;
      if (stableStringify(stored.values) !== stableStringify(version.values))
        summary.versionsDiffering.push(version.id);
      continue;
    }
    // A version the ledger has but the table does not was removed on purpose: not added again.
    // Each is inserted inside its own `once`, so the ledger never records a version that is missing.
    await ctx.once(`rules:rule-version:${version.id}`, async () => {
      // An approved version on the site (an administrator's, or an earlier shipped one) covering
      // the same pack, scope, regime and dates wins: the shipped one is left out, so the rule book
      // still loads, and the summary names it.
      const shipped = { ...version, status: 'approved' as const };
      const clash = findOverlaps([...approvedStored, shipped]).some(
        ([a, b]) => a.id === shipped.id || b.id === shipped.id,
      );
      if (clash) {
        summary.versionsOverlapping.push(version.id);
        return false;
      }
      await tx.insert(ruleVersions).values({
        orgId,
        ...versionColumns({ ...version, status: 'approved', verified: false }),
        origin: 'seed',
        changeNote: version.changeNote,
      });
      summary.versionsAdded += 1;
    });
  }

  // Provenance rows for every field of every seeded version that does not have one yet.
  const idByKey = new Map(
    (
      await tx
        .select({ id: ruleVersions.id, key: ruleVersions.versionKey })
        .from(ruleVersions)
        .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.origin, 'seed')))
    ).map((r) => [r.key, r.id]),
  );
  const have = new Set(
    (
      await tx
        .select({ v: ruleFieldProvenance.versionId, f: ruleFieldProvenance.field })
        .from(ruleFieldProvenance)
        .where(eq(ruleFieldProvenance.orgId, orgId))
    ).map((r) => `${r.v}|${r.f}`),
  );
  const rows: (typeof ruleFieldProvenance.$inferInsert)[] = [];
  for (const version of bundle.versions) {
    const versionId = idByKey.get(version.id);
    if (!versionId) continue;
    const detail = STATUTORY_PROVENANCE[version.id] ?? {};
    for (const [field, value] of Object.entries(version.values)) {
      if (have.has(`${versionId}|${field}`)) continue;
      const p = detail[field] ?? defaultProvenance;
      rows.push({
        orgId,
        versionId,
        field,
        sources: p.sources as unknown as object,
        confidence: p.confidence,
        review: p.review,
        note: p.note ?? null,
        verification: 'unverified',
        enteredBy: null,
        valueHash: hashValue(value as FieldValue),
      });
    }
  }
  for (let i = 0; i < rows.length; i += 200) {
    await tx.insert(ruleFieldProvenance).values(rows.slice(i, i + 200));
  }
  summary.provenanceAdded = rows.length;

  // The citations read in government sources reach a site seeded before them. A later set of
  // citations gets the next number.
  await ctx.once('rules:change:0001-primary-citations', async () => {
    const done = await refreshProvenance(tx, orgId, bundle.versions);
    summary.provenanceUpdated = done.fields;
    summary.provenanceRefused = done.refused;
    return done.fields > 0;
  });

  if (summary.versionsAdded > 0 || summary.packsAdded > 0 || summary.packsUpgraded.length > 0) {
    await tx
      .insert(ruleRevisions)
      .values({ orgId, revision: 1 })
      .onConflictDoUpdate({
        target: ruleRevisions.orgId,
        set: { revision: sql`${ruleRevisions.revision} + 1`, updatedAt: new Date() },
      });
    await writeAudit(tx, systemActor(orgId), {
      action: 'rules.seed',
      entityType: 'rules.pack',
      entityId: orgId,
      metadata: { ...summary, versionsDiffering: summary.versionsDiffering.length },
    });
  }
  return summary;
}

/**
 * Brings the provenance of shipped versions stored earlier up to the shipped one. Only the sources,
 * confidence, review text and note of `rule_field_provenance` change: never a value, a date, a
 * verification or anything on the version itself (its `source` text is frozen by the database once
 * approved, and the rules screen reads the provenance rows). A version whose stored values differ
 * from the shipped ones is refused whole; a field somebody entered or (even once) verified is left,
 * and so is one holding a source a person on this site typed. One audit entry names the fields
 * changed and the versions refused. A refusal is not retried: an approved version's values are
 * frozen and a shipped version never changes, so it would only be refused again.
 */
export async function refreshProvenance(
  tx: Executor,
  orgId: string,
  shipped: readonly RuleVersion[],
): Promise<{ fields: number; versions: string[]; refused: string[] }> {
  const stored = await tx
    .select({ id: ruleVersions.id, key: ruleVersions.versionKey, values: ruleVersions.values })
    .from(ruleVersions)
    .where(and(eq(ruleVersions.orgId, orgId), eq(ruleVersions.origin, 'seed')));
  const byKey = new Map(stored.map((r) => [r.key, r]));
  const rows = stored.length
    ? await tx
        .select()
        .from(ruleFieldProvenance)
        .where(
          and(
            eq(ruleFieldProvenance.orgId, orgId),
            inArray(
              ruleFieldProvenance.versionId,
              stored.map((r) => r.id),
            ),
          ),
        )
    : [];
  const byField = new Map(rows.map((r) => [`${r.versionId}|${r.field}`, r]));

  let fields = 0;
  const versions: string[] = [];
  const changed: Record<string, string[]> = {};
  const refused: string[] = [];
  for (const version of shipped) {
    const row = byKey.get(version.id);
    if (!row) continue;
    if (stableStringify(row.values) !== stableStringify(version.values)) {
      refused.push(version.id);
      continue;
    }
    const updated: string[] = [];
    for (const field of Object.keys(version.values)) {
      const p = STATUTORY_PROVENANCE[version.id]?.[field];
      const have = byField.get(`${row.id}|${field}`);
      if (!p || !have) continue;
      if (have.verification !== 'unverified' || have.firstVerifiedBy || have.enteredBy) continue;
      if ((have.sources as StoredSource[]).some(isPersonSource)) continue;
      const next = {
        sources: p.sources as unknown as object,
        confidence: p.confidence,
        review: p.review,
        note: p.note ?? null,
      };
      const now = {
        sources: have.sources,
        confidence: have.confidence,
        review: have.review,
        note: have.note,
      };
      if (stableStringify(now) === stableStringify(next)) continue;
      await tx
        .update(ruleFieldProvenance)
        .set({ ...next, updatedAt: new Date() })
        .where(and(eq(ruleFieldProvenance.orgId, orgId), eq(ruleFieldProvenance.id, have.id)));
      fields += 1;
      updated.push(field);
    }
    if (updated.length > 0) {
      versions.push(version.id);
      changed[version.id] = updated;
    }
  }
  if (fields > 0 || refused.length > 0) {
    await writeAudit(tx, systemActor(orgId), {
      action: 'rules.provenance.update',
      entityType: 'rules.pack',
      entityId: orgId,
      metadata: { fields, changed, refused },
    });
  }
  return { fields, versions, refused };
}

/** The statutory packs and their shipped versions as reference data (module `rules`). */
export const rulesReference = defineReferenceData({
  module: 'rules',
  apply: async (ctx) => {
    await seedStatutoryRules(ctx.db, ctx.orgId, ctx);
  },
});
