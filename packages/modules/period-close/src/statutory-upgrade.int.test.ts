import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from '@solarhr/db/orm';
import { withScope } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { restDays } from '@solarhr/module-attendance';
import { seedStatutoryRules } from '@solarhr/module-rules';
import { unapprovedWork } from './index';
import { policyBook, readStatutoryRules } from './policy';
import { seedPeriodCloseForTest } from './testing';

/*
 * A site that already holds the rules as overtime classes left them, then takes this release. The new
 * figures arrive as a pack of their own; until then, and for people the rule does not concern, the
 * lists work.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)(
  'statutory overtime figures on an existing site (database)',
  () => {
    let t: SeededTestDatabase;

    beforeAll(async () => {
      t = await createSeededTestDatabase();
      await seedPeriodCloseForTest(t);
      // As before this release: the new pack, its version and the record of having added them are not
      // there. Test data only (rules are never deleted through the product).
      await t.client.db.transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx.execute(sql`delete from rule_field_provenance p using rule_versions v
        where p.version_id = v.id and v.org_id = ${t.orgId} and v.pack_key = 'statutory_overtime'`);
        await tx.execute(
          sql`delete from rule_versions where org_id = ${t.orgId} and pack_key = 'statutory_overtime'`,
        );
        await tx.execute(
          sql`delete from rule_packs where org_id = ${t.orgId} and key = 'statutory_overtime'`,
        );
        await tx.execute(
          sql`delete from reference_ledger where org_id = ${t.orgId} and key like '%statutory_overtime%'`,
        );
      });
    }, 300_000);
    afterAll(() => t?.drop());

    it('lists work and rest days for people the rule does not concern, then receives the pack', async () => {
      const hr = await t.actor('hradmin');
      await expect(
        withScope(t.client.db, hr, (s) =>
          unapprovedWork(s, { from: '2026-09-26', to: '2026-10-25' }),
        ),
      ).resolves.toBeDefined();
      await expect(withScope(t.client.db, hr, (s) => restDays(s))).resolves.toBeDefined();

      const summary = await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
      expect(summary).toMatchObject({ packsAdded: 1, versionsAdded: 1 });
      expect(summary.packsDiffering).not.toContain('worker_protection');
      const rules = await withScope(t.client.db, hr, async (s) =>
        readStatutoryRules(await policyBook(s), '2026-10-25'),
      );
      expect(rules).toMatchObject({ dailyMinutes: 480, weeklyMinutes: 2880 });
    });
  },
);
