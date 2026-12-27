import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  attendanceDailyRecords,
  attendancePositions,
  attendancePunches,
  auditLog,
  documentVersions,
  documents,
} from '@solarhr/db';
import {
  confirmPurge,
  listDocuments,
  listPurgeDue,
  requestDownload,
  runRetentionSweep,
} from '@solarhr/core/documents';
import { withScope, systemActor, type Actor } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setObjectStore } from '@solarhr/core/storage';
import { ruleRepository } from '@solarhr/module-rules';
import {
  POLICY_PACK,
  punch,
  punchStatus,
  recordSelfieConsent,
  recomputeForPeople,
  saveBoundary,
  viewSelfie,
  dayDetail,
  zonedMs,
} from './index';
import { demoPolicyVersion } from './demo-policy';
import { SELFIE_CONSENT_TEXT, grantRole, seedAttendanceForTest } from './testing';

/*
 * Optional capture, switched by policy data: a selfie (own consent, retention from policy, viewing
 * needs a permission and is audited), the location check against a boundary (refused or flagged as
 * the policy says; no position stored without the location notice accepted, and none ever audited),
 * and a rule change in the middle of a month.
 * The policy versions here are test fixtures.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));
let n = 0;
const key = () => `capture-key-${String(++n).padStart(6, '0')}`;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
).toString('base64');

describe.skipIf(!gate.available)('capture rules (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let sameer: Actor; // L4: selfie required, location refused from 1 Nov
  let rohan: Actor; // L5: location flagged from 1 Nov
  let kavita: Actor;
  const sameerId = () => t.id('person:POS-0005');
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);

  beforeAll(async () => {
    store = await createTestObjectStore();
    setObjectStore(store.store);
    t = await createSeededTestDatabase();
    await seedAttendanceForTest(t);
    sameer = await grantRole(t, 'employee', 'employee');
    rohan = await t.actor('hrexec');
    kavita = await t.actor('hradmin');
    // A rule change on 1 November: the demo version ends the day before, a new one takes over.
    await withScope(t.client.db, systemActor(t.orgId), async (s) => {
      const repo = ruleRepository(s);
      const demo = demoPolicyVersion([
        'C-SUITE',
        'L1',
        'L2',
        'L3',
        'L4',
        'L5',
        'L6',
        'L7',
        'L8',
        'L9',
      ]);
      const ended = { ...demo, effectiveTo: '2026-10-31' };
      await repo.saveVersion(ended);
      const row = (code: string, value: string) => ({ keys: [code], value });
      const next = structuredClone(demo);
      next.id = `${POLICY_PACK}:test:2`;
      next.effectiveFrom = '2026-11-01';
      next.changeNote = 'Test fixture.';
      const edit = (field: string, rows: ReturnType<typeof row>[]) => {
        const f = next.values[field] as { rows: { keys: string[]; value: string }[] };
        for (const r of rows) {
          const target = f.rows.find((x) => x.keys[0] === r.keys[0]);
          if (target) target.value = r.value;
        }
      };
      edit('grace_minutes', [row('L4', '30')]);
      edit('selfie', [row('L4', 'required')]);
      edit('location_check', [row('L4', 'refuse'), row('L5', 'flag')]);
      edit('selfie_retention_days', [row('L4', '7')]);
      await repo.saveVersion(next);
    });
    await as(kavita, (s) =>
      saveBoundary(s, {
        locationId: t.id('location:PUN-HO'),
        centreLat: 18.5204,
        centreLng: 73.8567,
        radiusM: 150,
      }),
    );
  }, 240_000);
  afterAll(async () => {
    setObjectStore(undefined);
    await store?.cleanup();
    await t?.drop();
  });

  it('applies the rule version in force on each day: the same arrival is late before the change and not after', async () => {
    // Arrival at 09:20 for L4: a 15-minute grace in the demo version, 30 minutes from 1 November.
    for (const [day, late, version] of [
      ['2026-10-30', true, `${POLICY_PACK}:demo:1`],
      ['2026-11-03', false, `${POLICY_PACK}:test:2`],
    ] as const) {
      // Punches are inserted directly: selfie and location rules apply to live punches only.
      await t.client.db.insert(attendancePunches).values([
        {
          orgId: t.orgId,
          personId: sameerId(),
          punchedAt: ist(day, '09:20'),
          direction: 'in',
          kind: 'office',
          source: 'web',
          idempotencyKey: `fx-in-${day}`,
        },
        {
          orgId: t.orgId,
          personId: sameerId(),
          punchedAt: ist(day, '18:00'),
          direction: 'out',
          kind: 'office',
          source: 'web',
          idempotencyKey: `fx-out-${day}`,
        },
      ]);
      await as(kavita, (s) =>
        recomputeForPeople(
          s,
          { personIds: [sameerId()], from: day, to: day },
          { now: ist('2026-11-05', '10:00') },
        ),
      );
      const [record] = await t.client.db
        .select()
        .from(attendanceDailyRecords)
        .where(
          and(
            eq(attendanceDailyRecords.personId, sameerId()),
            eq(attendanceDailyRecords.workDate, day),
          ),
        );
      expect(record?.flags.includes('late')).toBe(late);
      expect(record?.versionIds).toContain(version);
    }
  });

  describe('location check', () => {
    const day = '2026-11-10';
    const withSelfie = { mediaType: 'image/png', base64: PNG };

    it('refuses a punch outside the boundary when the policy says refuse, and one with no usable position', async () => {
      await as(sameer, (s) => recordSelfieConsent(s, SELFIE_CONSENT_TEXT));
      await expect(
        as(sameer, (s) =>
          punch(
            s,
            {
              idempotencyKey: key(),
              source: 'phone',
              selfie: withSelfie,
              position: { lat: 18.62, lng: 73.95, accuracyM: 20 },
            },
            { now: ist(day, '09:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.outsideBoundary' });
      await expect(
        as(sameer, (s) =>
          punch(
            s,
            { idempotencyKey: key(), source: 'phone', selfie: withSelfie },
            { now: ist(day, '09:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.locationUnavailable' });
      await expect(
        as(sameer, (s) =>
          punch(
            s,
            {
              idempotencyKey: key(),
              source: 'phone',
              selfie: withSelfie,
              position: { lat: 18.5204, lng: 73.8567, accuracyM: 900 },
            },
            { now: ist(day, '09:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.locationUnavailable' });
    });

    it('accepts a punch inside the boundary, keeps only the result where no notice was accepted, and never audits the position', async () => {
      const result = await as(sameer, (s) =>
        punch(
          s,
          {
            idempotencyKey: key(),
            source: 'phone',
            selfie: withSelfie,
            position: { lat: 18.5205, lng: 73.8568, accuracyM: 12 },
          },
          { now: ist(day, '09:05') },
        ),
      );
      expect(result.locationStatus).toBe('inside');
      const [row] = await t.client.db
        .select()
        .from(attendancePunches)
        .where(eq(attendancePunches.id, result.punchId));
      expect(row!.locationDistanceM).toBeLessThan(20);
      expect(row!.locationAccuracyM).toBe(12);
      expect(await t.client.db.select().from(attendancePositions)).toEqual([]);
      const audit = await t.client.db.select().from(auditLog);
      const text = JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
      expect(text).not.toContain('18.5205');
      expect(text).not.toContain('73.8568');
    });

    it('flags (does not refuse) an outside punch under a "flag" policy, and the day carries the flag', async () => {
      const personId = t.id('person:POS-0003');
      const result = await as(rohan, (s) =>
        punch(
          s,
          {
            idempotencyKey: key(),
            source: 'phone',
            position: { lat: 18.7, lng: 73.9, accuracyM: 25 },
          },
          { now: ist(day, '09:00') },
        ),
      );
      expect(result.locationStatus).toBe('outside');
      const [record] = await t.client.db
        .select()
        .from(attendanceDailyRecords)
        .where(
          and(
            eq(attendanceDailyRecords.personId, personId),
            eq(attendanceDailyRecords.workDate, day),
          ),
        );
      expect(record?.flags).toContain('outside_boundary');
    });

    it('tells the screen what is captured and why', async () => {
      const status = await as(sameer, (s) => punchStatus(s, { now: ist(day, '10:00') }));
      expect(status.capture).toMatchObject({
        selfie: 'required',
        location: 'refuse',
        boundary: true,
        consent: true,
      });
      expect(status.next).toBe('out');
    });
  });

  describe('selfie', () => {
    const day = '2026-11-11';

    it('is required by policy, needs the person’s own consent, and the owner is set on the server', async () => {
      await expect(
        as(sameer, (s) =>
          punch(
            s,
            {
              idempotencyKey: key(),
              source: 'phone',
              position: { lat: 18.5204, lng: 73.8567, accuracyM: 10 },
            },
            { now: ist(day, '09:00') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.selfieRequired' });
      const result = await as(sameer, (s) =>
        punch(
          s,
          {
            idempotencyKey: key(),
            source: 'phone',
            selfie: { mediaType: 'image/png', base64: PNG },
            position: { lat: 18.5204, lng: 73.8567, accuracyM: 10 },
          },
          { now: ist(day, '09:00') },
        ),
      );
      const [row] = await t.client.db
        .select()
        .from(attendancePunches)
        .where(eq(attendancePunches.id, result.punchId));
      expect(row!.selfieDocumentId).toBeTruthy();
      const [doc] = await t.client.db
        .select()
        .from(documents)
        .where(eq(documents.id, row!.selfieDocumentId!));
      expect(doc).toMatchObject({
        ownerEntityType: 'attendance.punch',
        ownerEntityId: result.punchId,
        subjectUserId: sameerId(),
      });
      // Retention comes from the policy for the grade (7 days in the test version), not from code.
      expect(doc!.retentionUntil).toBe('2026-11-18');
      const [version] = await t.client.db
        .select()
        .from(documentVersions)
        .where(eq(documentVersions.documentId, doc!.id));
      expect(version).toBeTruthy();
    });

    it('is refused where the policy switched it off', async () => {
      // L5 has selfie off.
      await expect(
        as(rohan, (s) =>
          punch(
            s,
            {
              idempotencyKey: key(),
              source: 'phone',
              selfie: { mediaType: 'image/png', base64: PNG },
            },
            { now: ist(day, '09:30') },
          ),
        ),
      ).rejects.toMatchObject({ code: 'errors.attendance.selfieNotAllowed' });
    });

    it('can be viewed only with the permission, in scope, and every view is audited', async () => {
      const detail = await as(kavita, (s) =>
        dayDetail(s, { personId: sameerId(), date: day }, { now: ist(day, '12:00') }),
      );
      const withSelfie = detail.punches.find((p) => p.hasSelfie)!;
      expect(detail.canViewSelfie).toBe(true);
      // The employee holds no selfie-view permission, even for their own photo.
      await expect(as(sameer, (s) => viewSelfie(s, withSelfie.id))).rejects.toThrow();
      const before = await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'attendance.selfie.view'));
      const link = await as(kavita, (s) => viewSelfie(s, withSelfie.id));
      expect(link.url).toMatch(/^https?:/);
      const after = await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'attendance.selfie.view'));
      expect(after.length).toBe(before.length + 1);
      const last = after.at(-1)!;
      expect(last.actorUserId).toBe(kavita.userId);
      expect(last.entityId).toBe(withSelfie.id);
      expect(
        JSON.stringify(last, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
      ).not.toMatch(/https?:/);
    });

    it('one press sent twice at once stores one punch and one selfie, and the day is judged as ever', async () => {
      const day = '2026-11-12';
      const press = key();
      const send = () =>
        as(sameer, (s) =>
          punch(
            s,
            {
              idempotencyKey: press,
              source: 'phone',
              selfie: { mediaType: 'image/png', base64: PNG },
              position: { lat: 18.5204, lng: 73.8567, accuracyM: 10 },
            },
            { now: ist(day, '09:00') },
          ),
        );
      const before = (await t.client.db.select().from(documents)).length;
      const [first, second] = await Promise.all([send(), send()]);
      expect(second.punchId).toBe(first.punchId);
      expect([first.duplicate, second.duplicate].sort()).toEqual([false, true]);
      expect((await t.client.db.select().from(documents)).length).toBe(before + 1);
      await as(sameer, (s) =>
        punch(
          s,
          {
            idempotencyKey: key(),
            source: 'phone',
            selfie: { mediaType: 'image/png', base64: PNG },
            position: { lat: 18.5204, lng: 73.8567, accuracyM: 10 },
          },
          { now: ist(day, '18:00') },
        ),
      );
      const [record] = await t.client.db
        .select()
        .from(attendanceDailyRecords)
        .where(
          and(
            eq(attendanceDailyRecords.personId, sameerId()),
            eq(attendanceDailyRecords.workDate, day),
          ),
        );
      expect(record).toMatchObject({
        status: 'present',
        workedMinutes: 480,
        lateMinutes: 0,
        earlyMinutes: 0,
        flags: [],
      });
    });

    it('is never offered by core’s document lists or downloads, even to HR, and is still purged', async () => {
      const [punched] = await t.client.db
        .select({ id: documents.id })
        .from(documents)
        .innerJoin(attendancePunches, eq(attendancePunches.selfieDocumentId, documents.id))
        .where(eq(attendancePunches.personId, sameerId()))
        .limit(1);
      const listed = await as(kavita, (s) => listDocuments(s, { subjectUserId: sameerId() }));
      expect(listed.map((row) => row.document.id)).not.toContain(punched!.id);
      await expect(as(kavita, (s) => requestDownload(s, punched!.id))).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
      // Past its retention date it is still listed for purging, and can be purged.
      await runRetentionSweep(t.client.db, { now: ist('2026-12-01', '09:00') });
      const due = await as(kavita, (s) => listPurgeDue(s));
      expect(due.map((row) => row.id)).toContain(punched!.id);
      await expect(
        as(kavita, (s) =>
          confirmPurge(s, { documentIds: [punched!.id], reason: 'Past its retention date' }),
        ),
      ).resolves.toEqual({ purged: 1 });
    });
  });
});
