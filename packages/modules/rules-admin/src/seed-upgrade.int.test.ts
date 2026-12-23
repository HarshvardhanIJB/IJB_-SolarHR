import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, rulePacks, ruleVersions, type Database } from '@solarhr/db';
import { createReferenceContext, systemActor, withScope } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { parseBundle, serializeBundle, stableStringify } from '@solarhr/rules';
import {
  STATUTORY_PACKS,
  SUPERSEDED_PACK_DEFINITIONS,
  statutoryBundleJson,
} from '@solarhr/rules/packs';
import { ruleRepository, seedStatutoryRules } from './index';
import { versionColumns } from './repository';

const gate = await databaseTestGate();

/*
 * WP-37 added the `terminal_benefits` category to `wages_definition`. A database seeded before
 * stores the earlier definition: the seed upgrades it when it is still exactly the earlier shipped
 * default (with an audit entry), and leaves alone a definition an administrator changed.
 */
describe.skipIf(!gate.available)(
  'statutory seed upgrades an untouched earlier pack definition',
  () => {
    let t: SeededTestDatabase;
    const stored = (form: unknown) => parseBundle(serializeBundle([form as never], [])).packs[0];
    const current = STATUTORY_PACKS.find((p) => p.key === 'wages_definition')!;
    const earlier = SUPERSEDED_PACK_DEFINITIONS['wages_definition']![0]!;

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
    }, 240_000);
    afterAll(() => t?.drop());

    const definition = async () =>
      (
        await t.client.db
          .select({ d: rulePacks.definition })
          .from(rulePacks)
          .where(and(eq(rulePacks.orgId, t.orgId), eq(rulePacks.key, 'wages_definition')))
      )[0]!.d;

    it('upgrades the earlier shipped definition and writes an audit entry', async () => {
      await t.client.db
        .update(rulePacks)
        .set({ definition: stored(earlier) as never })
        .where(and(eq(rulePacks.orgId, t.orgId), eq(rulePacks.key, 'wages_definition')));
      const summary = await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
      expect(summary.packsUpgraded).toEqual(['wages_definition']);
      expect(summary.packsDiffering).toEqual([]);
      expect(stableStringify(await definition())).toBe(stableStringify(stored(current)));
      const audit = await t.client.db
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.action, 'rules.pack.upgraded')));
      expect(audit.map((a) => a.entityId)).toEqual(['wages_definition']);
    });

    it('a real site: never changes a stored definition, even an earlier shipped default', async () => {
      await t.client.db
        .update(rulePacks)
        .set({ definition: stored(earlier) as never })
        .where(and(eq(rulePacks.orgId, t.orgId), eq(rulePacks.key, 'wages_definition')));
      const summary = await t.client.db.transaction(async (tx) => {
        const { ctx } = await createReferenceContext(tx as unknown as Database, t.orgId, 'rules', {
          mode: 'real',
        });
        return seedStatutoryRules(tx, t.orgId, ctx);
      });
      expect(summary.packsUpgraded).toEqual([]);
      expect(summary.packsDiffering).toEqual(['wages_definition']);
      expect(stableStringify(await definition())).toBe(stableStringify(stored(earlier)));
    });

    it('leaves a definition an administrator changed alone', async () => {
      const changed = { ...stored(earlier)!, label: 'Wage bases (edited here)' };
      await t.client.db
        .update(rulePacks)
        .set({ definition: changed as never })
        .where(and(eq(rulePacks.orgId, t.orgId), eq(rulePacks.key, 'wages_definition')));
      const summary = await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
      expect(summary.packsUpgraded).toEqual([]);
      expect(summary.packsDiffering).toEqual(['wages_definition']);
      expect(stableStringify(await definition())).toBe(stableStringify(changed));
    });
  },
);

/*
 * A later release ships a statutory version whose dates overlap a version an administrator
 * entered and approved on the site. Chosen behaviour: the administrator's version wins; the
 * shipped one is left out (named in the summary, recorded in the ledger), and the book still loads.
 */
describe.skipIf(!gate.available)(
  'statutory seed and an administrator’s overlapping version',
  () => {
    let t: SeededTestDatabase;
    beforeAll(async () => {
      t = await createSeededTestDatabase();
    }, 240_000);
    afterAll(() => t?.drop());

    it('keeps the administrator’s approved version and leaves the shipped one out', async () => {
      const bundle = parseBundle(statutoryBundleJson());
      const plain = new Set(bundle.packs.filter((p) => !p.regimeAware).map((p) => p.key));
      const shipped = bundle.versions.find(
        (v) => !v.effectiveTo && !v.regime && !v.scope.state && plain.has(v.packKey),
      )!;
      const pack = bundle.packs.find((p) => p.key === shipped.packKey)!;
      await t.client.db.insert(rulePacks).values({
        orgId: t.orgId,
        key: pack.key,
        label: pack.label,
        description: pack.description ?? null,
        regimeAware: pack.regimeAware,
        definition: pack as never,
      });
      const ownKey = `${shipped.id}.entered-here`;
      await t.client.db.insert(ruleVersions).values({
        orgId: t.orgId,
        ...versionColumns({ ...shipped, id: ownKey, status: 'approved', verified: false }),
        origin: 'edit',
        changeNote: 'Entered and approved on the site',
      });

      const summary = await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
      expect(summary.versionsOverlapping).toContain(shipped.id);
      const keys = (
        await t.client.db
          .select({ key: ruleVersions.versionKey })
          .from(ruleVersions)
          .where(and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.packKey, shipped.packKey)))
      ).map((r) => r.key);
      expect(keys).toContain(ownKey);
      expect(keys).not.toContain(shipped.id);
      const book = await withScope(t.client.db, systemActor(t.orgId), (s) =>
        ruleRepository(s).loadRuleBook(),
      );
      const resolved = book.resolve(shipped.packKey, {
        date: shipped.effectiveFrom,
        scope: shipped.scope,
      });
      expect(resolved.versionIds).toContain(ownKey);

      // The next release does not try again.
      const again = await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
      expect(again.versionsOverlapping).toEqual([]);
      expect(again.versionsAdded).toBe(0);
    });
  },
);
