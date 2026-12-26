import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { auditLog, ruleFieldProvenance, ruleVersions, type Database } from '@solarhr/db';
import { createReferenceContext } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { parseBundle, stableStringify } from '@solarhr/rules';
import { STATUTORY_PROVENANCE, statutoryBundleJson } from '@solarhr/rules/packs';
import { refreshProvenance, seedStatutoryRules } from './seed';

const gate = await databaseTestGate();

/*
 * A site seeded before the government citations were recorded stores the earlier sources. The
 * reference step brings them up to the shipped ones and touches nothing else.
 */
const VERSION = 'pf.IN.2026-09-17';
const OLD = {
  sources: [{ id: 'old_summary', title: 'A summary read earlier', kind: 'secondary' }],
  confidence: 'secondary_only' as const,
  note: null,
};

describe.skipIf(!gate.available)('provenance of an existing site', () => {
  let t: SeededTestDatabase;
  const shipped = parseBundle(statutoryBundleJson()).versions;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
  }, 240_000);
  afterAll(() => t?.drop());

  const version = async () =>
    (
      await t.client.db
        .select()
        .from(ruleVersions)
        .where(and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.versionKey, VERSION)))
    )[0]!;

  const fieldRow = async (field: string) =>
    (
      await t.client.db
        .select()
        .from(ruleFieldProvenance)
        .where(
          and(
            eq(ruleFieldProvenance.versionId, (await version()).id),
            eq(ruleFieldProvenance.field, field),
          ),
        )
    )[0]!;

  /** Puts the version's rows back to how an earlier release stored them. */
  const makeOld = async () => {
    await t.client.db
      .update(ruleFieldProvenance)
      .set(OLD)
      .where(eq(ruleFieldProvenance.versionId, (await version()).id));
  };

  it('a release brings old sources up to date and leaves the version itself alone', async () => {
    await makeOld();
    const before = await version();
    const summary = await t.client.db.transaction(async (tx) => {
      const { ctx } = await createReferenceContext(tx as unknown as Database, t.orgId, 'rules', {
        mode: 'real',
        done: new Set(),
      });
      return seedStatutoryRules(tx, t.orgId, ctx);
    });
    expect(summary.provenanceUpdated).toBeGreaterThan(0);
    expect(summary.provenanceRefused).toEqual([]);

    const row = await fieldRow('wage_ceiling');
    const expected = STATUTORY_PROVENANCE[VERSION]!['wage_ceiling']!;
    expect(row.confidence).toBe('primary_confirmed');
    expect(stableStringify(row.sources)).toBe(stableStringify(expected.sources));
    expect(row.verification).toBe('unverified');

    // The whole version row: values, dates, `source`, `verified`.
    expect(await version()).toEqual(before);
    const audit = await t.client.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.action, 'rules.provenance.update')));
    expect(audit).toHaveLength(1);
  });

  it('refuses a version whose stored values differ from the shipped ones', async () => {
    await makeOld();
    const altered = shipped.map((v) =>
      v.id === VERSION
        ? {
            ...v,
            values: { ...v.values, employee_rate: { kind: 'rate' as const, percent: '10' } },
          }
        : v,
    );
    const done = await t.client.db.transaction((tx) => refreshProvenance(tx, t.orgId, altered));
    expect(done.refused).toEqual([VERSION]);
    expect((await fieldRow('wage_ceiling')).confidence).toBe('secondary_only');
  });

  it('leaves a field a person entered', async () => {
    await makeOld();
    await t.client.db
      .update(ruleFieldProvenance)
      .set({ enteredBy: '00000000-0000-4000-8000-000000000001' })
      .where(eq(ruleFieldProvenance.id, (await fieldRow('wage_ceiling')).id));
    await t.client.db.transaction((tx) => refreshProvenance(tx, t.orgId, shipped));
    expect((await fieldRow('wage_ceiling')).confidence).toBe('secondary_only');
    expect((await fieldRow('eps_rate')).confidence).toBe('primary_confirmed');
  });

  it('never overwrites a source a person on the site typed, even after a reopen', async () => {
    await makeOld();
    const typed = [{ id: 'reviewer', title: 'What our auditor read', kind: 'primary' as const }];
    await t.client.db
      .update(ruleFieldProvenance)
      .set({ sources: typed, enteredBy: null, verification: 'unverified' })
      .where(eq(ruleFieldProvenance.id, (await fieldRow('wage_ceiling')).id));
    await t.client.db.transaction((tx) => refreshProvenance(tx, t.orgId, shipped));
    expect((await fieldRow('wage_ceiling')).sources).toEqual(typed);
  });

  it('audits a refusal even when nothing updates, and names the fields it changes', async () => {
    const entries = () =>
      t.client.db
        .select({ metadata: auditLog.metadata })
        .from(auditLog)
        .where(and(eq(auditLog.orgId, t.orgId), eq(auditLog.action, 'rules.provenance.update')));
    const only = shipped.filter((v) => v.id === VERSION);
    const altered = only.map((v) => ({
      ...v,
      values: { ...v.values, employee_rate: { kind: 'rate' as const, percent: '10' } },
    }));
    const before = (await entries()).length;
    await t.client.db.transaction((tx) => refreshProvenance(tx, t.orgId, altered));
    let after = await entries();
    expect(after).toHaveLength(before + 1);
    expect(after.map((e) => e.metadata)).toContainEqual({
      fields: 0,
      changed: {},
      refused: [VERSION],
    });

    await makeOld();
    await t.client.db.transaction((tx) => refreshProvenance(tx, t.orgId, only));
    after = await entries();
    expect(
      after.some((e) =>
        (e.metadata as { changed?: Record<string, string[]> }).changed?.[VERSION]?.includes(
          'eps_rate',
        ),
      ),
    ).toBe(true);
  });
});
