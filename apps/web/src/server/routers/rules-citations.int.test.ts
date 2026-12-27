import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import { orgs, ruleFieldProvenance, ruleVersions } from '@solarhr/db';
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
  let karnatakaId: string;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await t.client.db.transaction((tx) => seedStatutoryRules(tx, t.orgId));
    const [row] = await t.client.db
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.versionKey, 'pf.IN.2026-09-17')));
    baseVersionId = row!.id;
    const [ka] = await t.client.db
      .select({ id: ruleVersions.id })
      .from(ruleVersions)
      .where(
        and(
          eq(ruleVersions.orgId, t.orgId),
          eq(ruleVersions.versionKey, 'working_hours.IN-KA.old_act.2025-04-01'),
        ),
      );
    karnatakaId = ka!.id;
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

    // A rewritten section is a new source with no citation; the stored one stays beside it.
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
    const [rewritten, stored] = (await ceiling(draft.id)).sources;
    expect(rewritten!.section).toBeUndefined();
    expect(rewritten!.kind).toBe('secondary');
    expect(stored).toEqual(cited);

    // Sending it again changes nothing: it stays uncited.
    await hr().save({
      id: draft.id,
      patch: {
        provenance: {
          wage_ceiling: {
            sources: [{ title: cited.title, url: cited.url!, section: 'para 2', kind: 'primary' }],
          },
        },
      },
    });
    const again = (await ceiling(draft.id)).sources[0]!;
    expect(again.section).toBeUndefined();
    expect(again.kind).toBe('secondary');

    // Citation fields of a new source are stored and returned.
    const later = {
      title: 'A later order',
      url: 'https://egazette.gov.in/later.pdf',
      issuer: 'A ministry',
      number: 'S.O. 1(E)',
      date: '2027-01-01',
      section: 'para 2',
    };
    await hr().save({
      id: draft.id,
      patch: { provenance: { wage_ceiling: { sources: [later] } } },
    });
    expect((await ceiling(draft.id)).sources[0]).toMatchObject(later);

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
    // The control: the same save with good values is accepted.
    await expect(
      send({ accessed: '2026-12-26', date: '2026-01-31', url: 'https://egazette.gov.in/a.pdf' }),
    ).resolves.toMatchObject({ ok: true });
    for (const bad of [
      { accessed: '2026-99-99' },
      { date: '2026-02-30' },
      { url: 'javascript:alert(1)' },
      { url: 'file:///etc/hosts' },
    ])
      await expect(send(bad), JSON.stringify(bad)).rejects.toThrow();
  });

  const fifty = { kind: 'count' as const, value: '50' };
  const overtime = async (id: string) =>
    (await hr().get({ id })).fields.find((f) => f.field === 'overtime_limit_hours')!;

  it('does not confirm the law’s figure typed with a blog as its source', async () => {
    const draft = await hr().create({
      mode: 'new_effective',
      baseVersionId: karnatakaId,
      effectiveFrom: '2027-04-01',
      changeNote: 'Test',
    });
    const saved = await hr().save({
      id: draft.id,
      patch: {
        values: { overtime_limit_hours: fifty },
        provenance: {
          overtime_limit_hours: {
            sources: [{ title: 'A blog' }],
            confidence: 'primary_confirmed',
          },
        },
      },
    });
    expect(saved.ok).toBe(true);
    const field = await overtime(draft.id);
    expect(field.confidence).toBe('assumed');
    expect(field.sources.map((s) => [s.title === 'A blog', s.forValue])).toEqual([
      [true, false],
      [false, true],
    ]);

    // Asking again on a later save changes nothing.
    await hr().save({
      id: draft.id,
      patch: { provenance: { overtime_limit_hours: { confidence: 'primary_confirmed' } } },
    });
    expect((await overtime(draft.id)).confidence).toBe('assumed');
  });

  const maharashtra = { country: 'IN' as const, state: 'MH' };
  const copyKarnataka = (effectiveFrom: string, scope?: typeof maharashtra) =>
    hr().create({
      mode: 'new_effective',
      baseVersionId: karnatakaId,
      effectiveFrom,
      ...(scope ? { scope } : {}),
      changeNote: 'Test',
    });
  /** Signs the Karnataka version off, so that a sign-off carried by mistake would show. */
  const signOff = () =>
    t.client.db
      .update(ruleFieldProvenance)
      .set({ verification: 'verified', verifiedBy: t.userId('admin'), verifiedAt: new Date() })
      .where(eq(ruleFieldProvenance.versionId, karnatakaId));
  const expectNothingCarried = async (id: string) => {
    for (const f of (await hr().get({ id })).fields) {
      expect(f.confidence, f.field).toBe('assumed');
      expect(f.verification, f.field).toBe('unverified');
      // The value keeps its author (nobody, for a shipped one); the bar on verifying is separate.
      expect(f.enteredBy, f.field).toBeNull();
      expect(
        f.sources.some((s) => s.forValue),
        f.field,
      ).toBe(false);
    }
  };
  const expectCarried = async (id: string) => {
    const { fields } = await hr().get({ id });
    expect(fields.every((f) => f.verification === 'verified')).toBe(true);
    expect(fields.some((f) => f.confidence === 'primary_confirmed')).toBe(true);
  };

  it('carries confirmation and sign-off to later days of the same place only', async () => {
    await signOff();
    await expectCarried((await copyKarnataka('2031-04-01')).id);
    const elsewhere = await copyKarnataka('2032-04-01', maharashtra);
    await expectNothingCarried(elsewhere.id);
    const saved = await hr().save({
      id: elsewhere.id,
      patch: { values: { overtime_limit_hours: fifty } },
    });
    expect(saved.ok).toBe(true);
    expect((await overtime(elsewhere.id)).confidence).toBe('assumed');
  });

  it('drops them when a copy is moved to another state by a later save', async () => {
    await signOff();
    const draft = await copyKarnataka('2033-04-01');
    await expectCarried(draft.id);
    const saved = await hr().save({ id: draft.id, patch: { scope: maharashtra } });
    expect(saved.ok).toBe(true);
    await expectNothingCarried(draft.id);
  });

  it('drops them when a save changes the dates', async () => {
    await signOff();
    const draft = await copyKarnataka('2034-04-01');
    await expectCarried(draft.id);
    const saved = await hr().save({ id: draft.id, patch: { effectiveFrom: '2035-04-01' } });
    expect(saved.ok).toBe(true);
    const { fields } = await hr().get({ id: draft.id });
    expect(fields.every((f) => f.verification === 'unverified')).toBe(true);
    expect(fields.some((f) => f.confidence === 'primary_confirmed')).toBe(false);
  });

  it('gives a value changed back its citation, unconfirmed', async () => {
    const draft = await hr().create({
      mode: 'new_effective',
      baseVersionId,
      effectiveFrom: '2032-04-01',
      changeNote: 'Test',
    });
    const before = await ceiling(draft.id);
    expect(before.confidence).toBe('primary_confirmed');
    for (const value of [{ kind: 'money' as const, paise: '3000000' }, before.value])
      await hr().save({ id: draft.id, patch: { values: { wage_ceiling: value as never } } });
    const after = await ceiling(draft.id);
    expect(after.value).toEqual(before.value);
    expect(after.sources).toEqual(before.sources);
    expect(after.confidence).toBe('assumed');
  });
});
