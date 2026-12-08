import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, rulePacks } from '@solarhr/db';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { parseBundle, serializeBundle, stableStringify } from '@solarhr/rules';
import { STATUTORY_PACKS, SUPERSEDED_PACK_DEFINITIONS } from '@solarhr/rules/packs';
import { seedStatutoryRules } from './index';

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
