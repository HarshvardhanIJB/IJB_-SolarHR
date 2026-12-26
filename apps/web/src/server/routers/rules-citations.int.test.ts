import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { orgs, ruleVersions } from '@solarhr/db';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { seedStatutoryRules } from '@solarhr/module-rules';
import { createCallerFactory, type Context } from '../trpc';
import { appRouter } from './_app';

const gate = await databaseTestGate();
const createCaller = createCallerFactory(appRouter);

/*
 * Saving a field's source through the router must not lose the citation of the government source
 * stored beside it.
 */
describe.skipIf(!gate.available)('rule citations survive a save (database)', () => {
  let t: SeededTestDatabase;
  let baseVersionId: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
    const [row] = await t.client.db
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.versionKey, 'pf.IN.2026-09-17')));
    baseVersionId = row!.id;
  }, 300_000);
  afterAll(() => t?.drop());

  const hr = () => {
    const context: Context = {
      pingDb: () => t.client.ping(),
      getDb: () => t.client.db,
      getSessionUser: async () => ({
        userId: t.userId('hradmin'),
        orgId: t.orgId,
        userType: 'staff',
        twoFactorEnabled: true,
      }),
      request: { requestId: 'test-request', ipAddress: '10.9.0.1' },
    };
    return createCaller(context).rules.versions;
  };
  const ceiling = async (id: string) =>
    (await hr().get({ id })).fields.find((f) => f.field === 'wage_ceiling')!;

  it('keeps the citation when a source is sent again without it, or another is added', async () => {
    const draft = await hr().create({
      mode: 'new_effective',
      baseVersionId,
      effectiveFrom: '2027-04-01',
      changeNote: 'Test',
    });
    const before = (await ceiling(draft.id)).sources;
    const cited = before[0]!;
    expect(cited.section).toBeTruthy();

    // The same source, sent as the screen would: title, link and nothing else.
    await hr().save({
      id: draft.id,
      patch: {
        provenance: {
          wage_ceiling: {
            sources: [{ title: cited.title, url: cited.url!, kind: 'secondary' }],
          },
        },
      },
    });
    expect((await ceiling(draft.id)).sources).toEqual(before);

    // A different source for the unchanged value: the cited one stays beside it.
    await hr().save({
      id: draft.id,
      patch: { provenance: { wage_ceiling: { sources: [{ title: 'Our own note' }] } } },
    });
    const after = (await ceiling(draft.id)).sources;
    expect(after.map((s) => s.title)).toEqual(['Our own note', cited.title]);
    expect(after[1]).toEqual(cited);

    // Citation fields sent are stored and returned.
    await hr().save({
      id: draft.id,
      patch: {
        provenance: {
          wage_ceiling: {
            sources: [{ title: cited.title, url: cited.url!, section: 'para 2' }],
          },
        },
      },
    });
    const edited = (await ceiling(draft.id)).sources[0]!;
    expect(edited.section).toBe('para 2');
    expect(edited.number).toBe(cited.number);
    expect(edited.issuer).toBe(cited.issuer);
    expect(edited.date).toBe(cited.date);

    // A save that does not mention sources leaves them.
    const kept = (await ceiling(draft.id)).sources;
    await hr().save({ id: draft.id, patch: { changeNote: 'Test again' } });
    expect((await ceiling(draft.id)).sources).toEqual(kept);
  });

  it('takes the citation off a changed value, and says what was cited before', async () => {
    const draft = await hr().create({
      mode: 'new_effective',
      baseVersionId,
      effectiveFrom: '2029-04-01',
      changeNote: 'Test',
    });
    const cited = (await ceiling(draft.id)).sources[0]!;
    await hr().save({
      id: draft.id,
      patch: { values: { wage_ceiling: { kind: 'money', paise: '3000000' } } },
    });
    const changed = await ceiling(draft.id);
    expect(changed.confidence).toBe('assumed');
    expect(changed.sources).toEqual([]);
    for (const part of [cited.issuer, cited.number, cited.date])
      expect(changed.note).toContain(part);

    // A field whose value did not change keeps its citation.
    const other = (await hr().get({ id: draft.id })).fields.find((f) => f.field === 'eps_rate')!;
    expect(other.confidence).toBe('primary_confirmed');
    expect(other.sources[0]!.section).toBeTruthy();
  });

  it('does not carry a citation over to a changed value whose source is given', async () => {
    const draft = await hr().create({
      mode: 'new_effective',
      baseVersionId,
      effectiveFrom: '2028-04-01',
      changeNote: 'Test',
    });
    await hr().save({
      id: draft.id,
      patch: {
        values: { wage_ceiling: { kind: 'money', paise: '3000000' } },
        provenance: { wage_ceiling: { sources: [{ title: 'A later notification' }] } },
      },
    });
    const changed = await ceiling(draft.id);
    expect(changed.sources.map((s) => s.title)).toEqual(['A later notification']);
    expect(changed.confidence).toBe('assumed');
    expect(changed.note).toContain('Previously cited');
  });

  it('refuses a date that is not one and a link that is not a web address', async () => {
    const draft = await hr().create({
      mode: 'new_effective',
      baseVersionId,
      effectiveFrom: '2030-04-01',
      changeNote: 'Test',
    });
    const send = (source: { accessed?: string; date?: string; url?: string }) =>
      hr().save({
        id: draft.id,
        patch: { provenance: { wage_ceiling: { sources: [{ title: 'A note', ...source }] } } },
      });
    for (const bad of [
      { accessed: '2026-99-99' },
      { date: '2026-02-30' },
      { url: 'javascript:alert(1)' },
      { url: 'file:///etc/hosts' },
    ])
      await expect(send(bad), JSON.stringify(bad)).rejects.toThrow();
  });
});
