import { and, eq, sql } from '@solarhr/db/orm';
import {
  rulePacks,
  ruleFieldProvenance,
  ruleRevisions,
  ruleVersions,
  type Executor,
} from '@solarhr/db';
import { systemActor, writeAudit } from '@solarhr/core';
import { parseBundle, RuleBook, stableStringify, type FieldValue } from '@solarhr/rules';
import {
  STATUTORY_PROVENANCE,
  statutoryBundleJson,
  type FieldProvenance,
} from '@solarhr/rules/packs';
import { hashValue, versionColumns } from './repository';

/*
 * Loads the statutory packs (WP-31) into an org's database, from `statutoryBundleJson()` and
 * `STATUTORY_PROVENANCE`. Idempotent and safe to repeat after the packs are upgraded in code:
 *
 *  - a pack that is already stored is left alone (a changed shape needs a new pack key);
 *  - a version that is already stored is never touched, whatever the code now says, because
 *    someone may have changed or verified it since (the ids whose seed data differs are
 *    reported);
 *  - a version that is not stored yet arrives approved and UNVERIFIED, with every field's
 *    provenance (sources, confidence, what to confirm). Nothing arrives verified.
 */

export interface SeedSummary {
  packsAdded: number;
  versionsAdded: number;
  versionsKept: number;
  /** Stored versions whose seed values in code differ from what is stored (left unchanged). */
  versionsDiffering: string[];
  /** Stored packs whose definition in code differs from what is stored (left unchanged). */
  packsDiffering: string[];
  provenanceAdded: number;
}

const BATCH = 40;

const defaultProvenance: FieldProvenance = {
  sources: [],
  confidence: 'assumed',
  review: 'Confirm this value against the source.',
};

export async function seedStatutoryRules(tx: Executor, orgId: string): Promise<SeedSummary> {
  const bundle = parseBundle(statutoryBundleJson());
  // Everything the code ships must be a valid book before any of it is stored.
  RuleBook.create({ packs: bundle.packs, versions: bundle.versions });

  const summary: SeedSummary = {
    packsAdded: 0,
    versionsAdded: 0,
    versionsKept: 0,
    versionsDiffering: [],
    packsDiffering: [],
    provenanceAdded: 0,
  };

  const storedPacks = new Map(
    (await tx.select().from(rulePacks).where(eq(rulePacks.orgId, orgId))).map((r) => [r.key, r]),
  );
  for (const pack of bundle.packs) {
    const stored = storedPacks.get(pack.key);
    if (stored) {
      if (stableStringify(stored.definition) !== stableStringify(pack))
        summary.packsDiffering.push(pack.key);
      continue;
    }
    await tx.insert(rulePacks).values({
      orgId,
      key: pack.key,
      label: pack.label,
      description: pack.description ?? null,
      regimeAware: pack.regimeAware,
      definition: pack,
    });
    summary.packsAdded += 1;
  }

  const storedVersions = new Map(
    (await tx.select().from(ruleVersions).where(eq(ruleVersions.orgId, orgId))).map((r) => [
      r.versionKey,
      r,
    ]),
  );
  const fresh = [];
  for (const version of bundle.versions) {
    const stored = storedVersions.get(version.id);
    if (stored) {
      summary.versionsKept += 1;
      if (stableStringify(stored.values) !== stableStringify(version.values))
        summary.versionsDiffering.push(version.id);
      continue;
    }
    fresh.push(version);
  }
  for (let i = 0; i < fresh.length; i += BATCH) {
    const chunk = fresh.slice(i, i + BATCH);
    await tx.insert(ruleVersions).values(
      chunk.map((v) => ({
        orgId,
        ...versionColumns({ ...v, status: 'approved', verified: false }),
        origin: 'seed',
        changeNote: v.changeNote,
      })),
    );
    summary.versionsAdded += chunk.length;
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

  if (summary.versionsAdded > 0 || summary.packsAdded > 0) {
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
