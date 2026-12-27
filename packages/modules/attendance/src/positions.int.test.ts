import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, asc, eq, isNotNull, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  attendanceCheckIns,
  attendanceLocationSettings,
  attendancePositions,
  attendancePunches,
  auditLog,
  documentVersions,
  documents,
} from '@solarhr/db';
import { approveRequest, businessDate, rejectRequest, withScope, type Actor } from '@solarhr/core';
import { listDocuments, requestDownload } from '@solarhr/core/documents';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { setObjectStore, type ObjectStore } from '@solarhr/core/storage';
import {
  acceptLocationNotice,
  dayDetail,
  locationRetention,
  noticePending,
  punch,
  punchStatus,
  recordCheckIn,
  runLocationRetentionSweep,
  saveBoundary,
  saveLocationRetention,
  viewCheckInPhoto,
  viewDayLocations,
  viewSiteDay,
  zonedMs,
  LOCATION_NOTICE_VERSION,
} from './index';
import { checkLocationFromOctober, retentionOf } from './positions.fixture';
import { grantRole, seedAttendanceForTest } from './testing';

/*
 * Where punches and check-ins are kept and who sees them: coordinates only under a location check,
 * never for work from home, only after the notice; check-ins on field days only; every view of
 * someone else's audited and limited to scope; and the retention sweep, which is the one path that
 * can delete a position. Fixed past dates: the database judges a deletion by its own clock.
 */

const gate = await databaseTestGate();
const TZ = 'Asia/Kolkata';
const ist = (date: string, hhmm: string) => new Date(zonedMs(date, hhmm, TZ));
let n = 0;
const key = () => `place-key-${String(++n).padStart(6, '0')}`;
const NOTICE = 'The location notice as it was shown to the person.';
const OFFICE = { lat: 18.5204, lng: 73.8567, accuracyM: 12 };
const AWAY = { lat: 18.62, lng: 73.95, accuracyM: 25 };
/** A JPEG with a GPS position in its EXIF block. */
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x07, 0x4a, 0x46, 0x49, 0x46, 0x00, 0xff, 0xe1, 0x00, 0x0b, 0x45,
  0x78, 0x69, 0x66, 0x47, 0x50, 0x53, 0x4d, 0x4b, 0xff, 0xda, 0x00, 0x04, 0x01, 0x00, 0x12, 0x34,
  0xff, 0xd9,
]).toString('base64');
/** Another picture: one byte of the image differs. */
const OTHER_JPEG = (() => {
  const bytes = Buffer.from(JPEG, 'base64');
  bytes[bytes.length - 3] = 0x35;
  return bytes.toString('base64');
})();

describe.skipIf(!gate.available)('positions and check-ins (database)', () => {
  let t: SeededTestDatabase;
  let store: TestObjectStore;
  let sameer: Actor; // L4, location flagged from October, reports to Farhan
  let farhan: Actor; // manager: attendance.location.view over his team only
  let rohan: Actor; // HR executive, L5, location refused from October
  let kavita: Actor; // HR administrator
  let vikram: Actor; // payroll
  let sameerId: string;
  let rohanId: string;
  const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
    withScope(t.client.db, actor, work);
  const accept = (actor: Actor, at: Date, retentionDays = 30, version = LOCATION_NOTICE_VERSION) =>
    as(actor, (s) =>
      acceptLocationNotice(s, { text: NOTICE, retentionDays, version }, { now: at }),
    );
  const punchAs = (actor: Actor, at: Date, extra: Partial<Parameters<typeof punch>[1]> = {}) =>
    as(actor, (s) => punch(s, { idempotencyKey: key(), source: 'phone', ...extra }, { now: at }));
  const positionOf = async (punchId: string) => {
    const [row] = await t.client.db
      .select()
      .from(attendancePositions)
      .where(eq(attendancePositions.punchId, punchId));
    return row ?? null;
  };
  const views = () =>
    t.client.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'attendance.location.view'))
      .orderBy(asc(auditLog.seq));

  beforeAll(async () => {
    store = await createTestObjectStore();
    setObjectStore(store.store);
    t = await createSeededTestDatabase();
    await seedAttendanceForTest(t);
    await checkLocationFromOctober(t, { L4: 'flag', L5: 'refuse' });
    sameer = await grantRole(t, 'employee', 'employee');
    farhan = await grantRole(t, 'manager', 'hiring_manager', { type: 'all' });
    rohan = await t.actor('hrexec');
    kavita = await t.actor('hradmin');
    vikram = await grantRole(t, 'payroll', 'payroll');
    sameerId = t.id('person:POS-0005');
    rohanId = t.id('person:POS-0003');
    await as(kavita, (s) =>
      saveBoundary(s, {
        locationId: t.id('location:PUN-HO'),
        centreLat: OFFICE.lat,
        centreLng: OFFICE.lng,
        radiusM: 150,
      }),
    );
    await retentionOf(t, 30);
  }, 240_000);
  afterAll(async () => {
    setObjectStore(undefined);
    await store?.cleanup();
    await t?.drop();
  });

  describe('what a punch stores', () => {
    it('nothing until the notice is accepted, and judges the punch the same', async () => {
      const result = await punchAs(sameer, ist('2026-10-01', '09:00'), { position: OFFICE });
      expect(result.locationStatus).toBe('inside');
      expect(await positionOf(result.punchId)).toBeNull();
      const status = await as(sameer, (s) => punchStatus(s, { now: ist('2026-10-01', '10:00') }));
      expect(status.capture.notice).toEqual({ retentionDays: 30, accepted: false });
    });

    it('refuses an acceptance of other wording than is in force, and records none', async () => {
      await expect(accept(sameer, ist('2026-10-01', '09:30'), 30, 'v0')).rejects.toMatchObject({
        code: 'errors.attendance.noticeOutdated',
      });
      const status = await as(sameer, (s) => punchStatus(s, { now: ist('2026-10-01', '09:40') }));
      expect(status.capture.notice).toEqual({ retentionDays: 30, accepted: false });
    });

    it('the coordinates, the accuracy and the fence judged against, once accepted', async () => {
      await accept(sameer, ist('2026-10-01', '10:00'));
      const inside = await punchAs(sameer, ist('2026-10-01', '18:00'), { position: OFFICE });
      expect(await positionOf(inside.punchId)).toMatchObject({
        latitude: OFFICE.lat,
        longitude: OFFICE.lng,
        accuracyM: 12,
        workDate: '2026-10-01',
        siteId: t.id('location:PUN-HO'),
        fence: { type: 'circle', lat: OFFICE.lat, lng: OFFICE.lng, radiusM: 150 },
      });
      const outside = await punchAs(sameer, ist('2026-10-02', '09:00'), { position: AWAY });
      expect(outside.locationStatus).toBe('outside');
      expect((await positionOf(outside.punchId))?.fence).toMatchObject({ radiusM: 150 });
      // A reading too poor to judge is kept with its accuracy and no fence.
      const poor = await punchAs(sameer, ist('2026-10-02', '18:00'), {
        position: { ...OFFICE, accuracyM: 900 },
      });
      expect(poor.locationStatus).toBe('unavailable');
      expect(await positionOf(poor.punchId)).toMatchObject({ accuracyM: 900, fence: null });
      const audit = await t.client.db.select().from(auditLog);
      const written = JSON.stringify(audit, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
      expect(written).not.toContain(String(AWAY.lat));
      expect(written).not.toContain(String(AWAY.lng));
    });

    it('never for work from home, and nothing where the policy does not check location', async () => {
      const home = await punchAs(sameer, ist('2026-10-05', '09:00'), {
        kind: 'wfh',
        position: AWAY,
      });
      expect(await positionOf(home.punchId)).toBeNull();
      // The check-out of a day at home is one too, whatever the screen sends.
      const out = await punchAs(sameer, ist('2026-10-05', '18:00'), { position: AWAY });
      expect(await positionOf(out.punchId)).toBeNull();
      // Before October the demo policy checks nothing for L4.
      const off = await punchAs(sameer, ist('2026-09-15', '09:00'), { position: OFFICE });
      expect(off.locationStatus).toBe('not_checked');
      expect(await positionOf(off.punchId)).toBeNull();
      const status = await as(sameer, (s) => punchStatus(s, { now: ist('2026-09-15', '10:00') }));
      expect(status.capture.notice).toBeNull();
    });

    it('asks again when the period changes, and refuses an acceptance of the old one', async () => {
      await retentionOf(t, 45);
      const unread = await punchAs(sameer, ist('2026-10-06', '09:00'), { position: OFFICE });
      expect(await positionOf(unread.punchId)).toBeNull();
      await expect(accept(sameer, ist('2026-10-06', '09:30'), 30)).rejects.toMatchObject({
        code: 'errors.attendance.noticeChanged',
      });
      await retentionOf(t, 30);
      // 30 days is what was accepted last: the same notice again.
      const read = await punchAs(sameer, ist('2026-10-06', '18:00'), { position: OFFICE });
      expect(await positionOf(read.punchId)).not.toBeNull();
      await expect(
        as(sameer, (s) => saveLocationRetention(s, { retentionDays: 9 })),
      ).rejects.toMatchObject({ code: 'errors.core.accessDenied' });
    });
  });

  describe('field check-ins', () => {
    const day = '2026-10-07';
    const checkIn = (at: Date, extra: Partial<Parameters<typeof recordCheckIn>[1]> = {}) =>
      as(sameer, (s) =>
        recordCheckIn(
          s,
          { idempotencyKey: key(), place: 'Demo substation', ...extra },
          { now: at },
        ),
      );

    it('are for a field day only, and need a place or a note', async () => {
      await expect(checkIn(ist(day, '09:00'))).rejects.toMatchObject({
        code: 'errors.attendance.notFieldDay',
      });
      const duty = await punchAs(sameer, ist(day, '09:05'), { kind: 'on_duty', position: AWAY });
      expect(duty.locationStatus).toBe('not_checked');
      expect(await positionOf(duty.punchId)).toMatchObject({ latitude: AWAY.lat, fence: null });
      await expect(checkIn(ist(day, '10:00'), { place: '  ' })).rejects.toMatchObject({
        code: 'errors.attendance.checkInEmpty',
      });
    });

    it('keep the time, place and position, once per press, with a photo stripped of its position', async () => {
      const press = key();
      const sent = {
        idempotencyKey: press,
        note: 'Meter cubicle checked',
        position: AWAY,
        photo: { base64: JPEG },
      };
      const first = await checkIn(ist(day, '11:00'), sent);
      // A retry sends what the first try sent.
      const again = await checkIn(ist(day, '11:01'), sent);
      expect(again).toMatchObject({ duplicate: true, checkInId: first.checkInId });
      const rows = await t.client.db.select().from(attendanceCheckIns);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ place: 'Demo substation', workDate: day });
      const [position] = await t.client.db
        .select()
        .from(attendancePositions)
        .where(eq(attendancePositions.checkInId, first.checkInId));
      expect(position).toMatchObject({ latitude: AWAY.lat, fence: null });
      const [doc] = await t.client.db
        .select()
        .from(documents)
        .where(eq(documents.id, rows[0]!.photoDocumentId!));
      // No date of its own: the location sweep alone decides when the photo goes.
      expect(doc).toMatchObject({ subjectUserId: sameerId, retentionUntil: null });
      // Core's own lists and downloads never offer it, not even to HR.
      const listed = await as(kavita, (s) => listDocuments(s, { subjectUserId: sameerId }));
      expect(listed.map((row) => row.document.id)).not.toContain(doc!.id);
      await expect(as(kavita, (s) => requestDownload(s, doc!.id))).rejects.toMatchObject({
        code: 'errors.core.accessDenied',
      });
      const [version] = await t.client.db
        .select()
        .from(documentVersions)
        .where(eq(documentVersions.documentId, doc!.id));
      const bytes = (await store.store.get(version!.storageKey))!.toString('latin1');
      expect(bytes).toContain('JFIF');
      expect(bytes).not.toContain('GPSMK');
      const status = await as(sameer, (s) => punchStatus(s, { now: ist(day, '12:00') }));
      expect(status.fieldDay).toBe(true);
      expect(status.checkIns).toHaveLength(1);
    });

    it('store one photo for two submits of one press, and refuse an edited retry', async () => {
      const press = key();
      const before = (await t.client.db.select().from(documents)).length;
      const send = () =>
        checkIn(ist(day, '14:00'), { idempotencyKey: press, photo: { base64: JPEG } });
      const [a, b] = await Promise.all([send(), send()]);
      expect(a!.checkInId).toBe(b!.checkInId);
      expect([a!.duplicate, b!.duplicate].sort()).toEqual([false, true]);
      expect((await t.client.db.select().from(documents)).length).toBe(before + 1);
      await expect(
        checkIn(ist(day, '14:05'), {
          idempotencyKey: press,
          place: 'Demo yard',
          photo: { base64: JPEG },
        }),
      ).rejects.toMatchObject({ code: 'errors.attendance.checkInChanged' });
      // The same words with a replaced photo is an edited retry too.
      await expect(
        checkIn(ist(day, '14:06'), { idempotencyKey: press, photo: { base64: OTHER_JPEG } }),
      ).rejects.toMatchObject({ code: 'errors.attendance.checkInChanged' });
      expect((await t.client.db.select().from(documents)).length).toBe(before + 1);
    });

    const placedOf = async (checkInId: string) =>
      t.client.db
        .select()
        .from(attendancePositions)
        .where(eq(attendancePositions.checkInId, checkInId));

    it('keep no position for someone who has not accepted the notice', async () => {
      const other = '2026-10-08';
      await punchAs(rohan, ist(other, '09:00'), { kind: 'on_duty', position: AWAY });
      const made = await as(rohan, (s) =>
        recordCheckIn(
          s,
          { idempotencyKey: key(), place: 'Demo office', position: AWAY, photo: { base64: JPEG } },
          { now: ist(other, '11:00') },
        ),
      );
      expect(await placedOf(made.checkInId)).toEqual([]);
    });

    it('keep no position where the location check is off, though the notice was accepted', async () => {
      // Before October the demo policy checks nothing for L4.
      const off = '2026-09-16';
      await punchAs(sameer, ist(off, '09:00'), { kind: 'on_duty', position: AWAY });
      const made = await checkIn(ist(off, '11:00'), { position: AWAY });
      expect(await placedOf(made.checkInId)).toEqual([]);
    });
  });

  /** A check-in of the person that has a photo. */
  const photoCheckIn = async (personId: string) => {
    const [row] = await t.client.db
      .select()
      .from(attendanceCheckIns)
      .where(
        and(
          eq(attendanceCheckIns.personId, personId),
          isNotNull(attendanceCheckIns.photoDocumentId),
        ),
      )
      .orderBy(asc(attendanceCheckIns.recordedAt))
      .limit(1);
    return row!;
  };

  describe('who sees them', () => {
    const day = '2026-10-07';

    it('a person sees their own without an audit row', async () => {
      const before = (await views()).length;
      const mine = await as(sameer, (s) => viewDayLocations(s, { personId: sameerId, date: day }));
      expect(mine.own).toBe(true);
      expect(mine.events.map((e) => e.type)).toEqual(['punch', 'check_in', 'check_in']);
      expect((await views()).length).toBe(before);
    });

    it('the reporting manager and HR see them by permission and scope, each view audited', async () => {
      const before = (await views()).length;
      const seen = await as(farhan, (s) => viewDayLocations(s, { personId: sameerId, date: day }));
      expect(seen.events[1]!.position).toEqual(AWAY);
      await as(kavita, (s) => viewDayLocations(s, { personId: sameerId, date: day }));
      const after = await views();
      expect(after.length).toBe(before + 2);
      expect(after.at(-2)!.actorUserId).toBe(farhan.userId);
      expect(after.at(-1)!.metadata).toMatchObject({ personId: sameerId, date: day });
    });

    it('nobody out of scope or without the permission does', async () => {
      // Rohan does not report to Farhan.
      await expect(
        as(farhan, (s) => viewDayLocations(s, { personId: rohanId, date: day })),
      ).rejects.toMatchObject({ code: 'errors.core.notFound' });
      for (const actor of [vikram, sameer]) {
        const someone = actor === sameer ? rohanId : sameerId;
        await expect(
          as(actor, (s) => viewDayLocations(s, { personId: someone, date: day })),
        ).rejects.toMatchObject({ code: 'errors.core.accessDenied' });
      }
      // Payroll reads the day, but not where it happened.
      const detail = await as(vikram, (s) =>
        dayDetail(s, { personId: sameerId, date: day }, { now: ist(day, '20:00') }),
      );
      expect(detail.canViewLocations).toBe(false);
      expect(detail.checkIns).toEqual([]);
      const checked = await photoCheckIn(sameerId);
      await expect(as(vikram, (s) => viewCheckInPhoto(s, checked.id))).rejects.toMatchObject({
        code: 'errors.core.notFound',
      });
    });

    const photoViews = () =>
      t.client.db.select().from(auditLog).where(eq(auditLog.action, 'attendance.location.photo'));

    it('a photo opens for its owner without an audit row, and for a manager in scope with one', async () => {
      const checked = await photoCheckIn(sameerId);
      expect((await as(sameer, (s) => viewCheckInPhoto(s, checked.id))).url).toMatch(/^https?:/);
      expect(await photoViews()).toHaveLength(0);
      expect((await as(farhan, (s) => viewCheckInPhoto(s, checked.id))).url).toMatch(/^https?:/);
      const after = await photoViews();
      expect(after).toHaveLength(1);
      expect(after[0]).toMatchObject({ actorUserId: farhan.userId, entityId: checked.id });
      // Rohan does not report to Farhan.
      const outside = await photoCheckIn(rohanId);
      await expect(as(farhan, (s) => viewCheckInPhoto(s, outside.id))).rejects.toMatchObject({
        code: 'errors.core.notFound',
      });
      expect(await photoViews()).toHaveLength(1);
    });

    it('a site’s day holds only the viewer’s scope, and the audit names the site, date and person', async () => {
      await accept(rohan, ist(day, '08:00'));
      await punchAs(rohan, ist(day, '09:00'), { position: OFFICE });
      const siteId = t.id('location:PUN-HO');
      const all = await as(kavita, (s) => viewSiteDay(s, { siteId, date: day }));
      expect(all.people.map((p) => p.person.id).sort()).toEqual([rohanId, sameerId].sort());
      const before = (await views()).length;
      const team = await as(farhan, (s) => viewSiteDay(s, { siteId, date: day }));
      expect(team.people.map((p) => p.person.id)).toEqual([sameerId]);
      const after = await views();
      expect(after.length).toBe(before + 1);
      expect(after.at(-1)!.metadata).toMatchObject({ personId: sameerId, date: day, siteId });
    });

    it('lists for HR who has not accepted, with what that stops', async () => {
      const pending = await as(kavita, (s) => noticePending(s, { now: ist(day, '12:00') }));
      expect(pending.people.map((p) => p.personId)).not.toContain(sameerId);
      await retentionOf(t, 31);
      const asked = await as(kavita, (s) => noticePending(s, { now: ist(day, '12:00') }));
      expect(asked.people.find((p) => p.personId === sameerId)?.mode).toBe('flag');
      expect(asked.people.find((p) => p.personId === rohanId)?.mode).toBe('refuse');
      const team = await as(farhan, (s) => noticePending(s, { now: ist(day, '12:00') }));
      expect(team.people.map((p) => p.personId)).not.toContain(rohanId);
      await retentionOf(t, 30);
    });
  });

  describe('retention', () => {
    // With 30 days, on 6 November positions dated before 7 October are past the period.
    const now = ist('2026-11-06', '09:00');

    it('lets nothing but the sweep delete a position, and nothing change one', async () => {
      const [old] = await t.client.db
        .select()
        .from(attendancePositions)
        .where(eq(attendancePositions.workDate, '2026-10-01'))
        .limit(1);
      const where = eq(attendancePositions.id, old!.id);
      await expect(
        as(kavita, (s) => s.tx.delete(attendancePositions).where(where)),
      ).rejects.toThrow();
      await expect(t.client.db.delete(attendancePositions).where(where)).rejects.toThrow();
      await expect(
        t.client.db.update(attendancePositions).set({ accuracyM: 1 }).where(where),
      ).rejects.toThrow();
      // Saying it is the sweep does not let a position inside the period go.
      const today = businessDate(TZ, new Date());
      const [recent] = await t.client.db
        .insert(attendancePositions)
        .values({
          orgId: t.orgId,
          personId: sameerId,
          punchId: (
            await t.client.db
              .insert(attendancePunches)
              .values({
                orgId: t.orgId,
                personId: sameerId,
                punchedAt: new Date(),
                direction: 'in',
                source: 'web',
                idempotencyKey: 'guard-recent',
              })
              .returning()
          )[0]!.id,
          workDate: today,
          latitude: OFFICE.lat,
          longitude: OFFICE.lng,
          accuracyM: 5,
          capturedAt: new Date(),
        })
        .returning();
      await expect(
        t.client.db.transaction(async (tx) => {
          await tx.execute(sql`select set_config('solarhr.location_sweep', 'on', true)`);
          await tx.delete(attendancePositions).where(eq(attendancePositions.id, recent!.id));
        }),
      ).rejects.toThrow();
    });

    it('removes positions and photos past the period and keeps the punch, its result and the place', async () => {
      const punchesBefore = await t.client.db
        .select()
        .from(attendancePunches)
        .orderBy(asc(attendancePunches.id));
      const positionsBefore = await t.client.db.select().from(attendancePositions);
      const past = positionsBefore.filter((p) => p.workDate < '2026-10-07');
      expect(past.length).toBeGreaterThan(0);
      const checked = await photoCheckIn(sameerId);
      const photos = await t.client.db
        .select()
        .from(attendanceCheckIns)
        .where(
          and(
            eq(attendanceCheckIns.workDate, '2026-10-07'),
            isNotNull(attendanceCheckIns.photoDocumentId),
          ),
        );
      // On 6 November the 7th is exactly the period's age: it is kept.
      const kept = await runLocationRetentionSweep(t.client.db, { now });
      expect(kept).toEqual({ positions: past.length, photos: 0, errors: 0 });
      const onTheDay = await t.client.db
        .select()
        .from(attendancePositions)
        .where(eq(attendancePositions.workDate, '2026-10-07'));
      expect(onTheDay.length).toBeGreaterThan(0);
      // A day later the check-in of 7 October, and its photo, are past the period too.
      // The object store refuses: the positions still go, and the photos wait for the next run.
      const refusing: ObjectStore = {
        put: (...args) => store.store.put(...args),
        get: (...args) => store.store.get(...args),
        head: (...args) => store.store.head(...args),
        presignGet: (...args) => store.store.presignGet(...args),
        presignPut: (...args) => store.store.presignPut(...args),
        delete: () => Promise.reject(new Error('store down')),
      };
      const stuck = await runLocationRetentionSweep(t.client.db, {
        now: ist('2026-11-07', '09:00'),
        deps: { store: refusing },
      });
      expect(stuck).toEqual({ positions: onTheDay.length, photos: 0, errors: photos.length });
      const retried = await runLocationRetentionSweep(t.client.db, {
        now: ist('2026-11-07', '09:30'),
      });
      expect(retried).toEqual({ positions: 0, photos: photos.length, errors: 0 });

      expect(
        await t.client.db.select().from(attendancePunches).orderBy(asc(attendancePunches.id)),
      ).toEqual(punchesBefore);
      expect(await photoCheckIn(sameerId)).toEqual(checked);
      const [doc] = await t.client.db
        .select()
        .from(documents)
        .where(eq(documents.id, checked!.photoDocumentId!));
      expect(doc!.status).toBe('purged');
      const swept = await t.client.db
        .select()
        .from(auditLog)
        .where(eq(auditLog.action, 'attendance.location.sweep'))
        .orderBy(asc(auditLog.seq));
      // One row for each run's positions, one for the photos once they could be purged.
      expect(swept.map((row) => row.metadata)).toMatchObject([
        { positions: past.length },
        { positions: onTheDay.length },
        { photos: photos.length },
      ]);
      // Running again removes nothing and writes nothing.
      const again = await runLocationRetentionSweep(t.client.db, {
        now: ist('2026-11-07', '10:00'),
      });
      expect(again).toEqual({ positions: 0, photos: 0, errors: 0 });
      const mine = await as(sameer, (s) =>
        viewDayLocations(s, { personId: sameerId, date: '2026-10-07' }),
      );
      expect(mine.events.every((e) => e.position === null)).toBe(true);
    });

    it('does nothing where no period is set', async () => {
      await t.client.db
        .delete(attendanceLocationSettings)
        .where(eq(attendanceLocationSettings.orgId, t.orgId));
      const result = await runLocationRetentionSweep(t.client.db, {
        now: ist('2026-12-20', '09:00'),
      });
      expect(result).toEqual({ positions: 0, photos: 0, errors: 0 });
      // The list says there is nothing to accept, not that everyone has.
      expect(
        await as(kavita, (s) => noticePending(s, { now: ist('2026-10-07', '12:00') })),
      ).toEqual({ retentionDays: null, people: [] });
    });
  });

  describe('changing the period', () => {
    it('lengthens at once, and shortens only when a second person approves', async () => {
      const save = (actor: Actor, retentionDays: number) =>
        as(actor, (s) => saveLocationRetention(s, { retentionDays }));
      const period = () => as(kavita, (s) => locationRetention(s));
      const request = async () => {
        const [row] = await t.client.db
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.entityType, 'attendance.location_retention'),
              eq(approvalRequests.status, 'pending'),
            ),
          );
        return row!;
      };
      // A second HR administrator, there to be asked from the start.
      const second = await grantRole(t, 'admin', 'hr_admin');
      // The last test took the settings row away: the first period needs no approval.
      expect(await save(kavita, 30)).toEqual({ awaitingApproval: false });
      expect(await save(kavita, 60)).toEqual({ awaitingApproval: false });
      expect(await period()).toEqual({ retentionDays: 60, pendingDays: null });

      expect(await save(kavita, 1)).toEqual({ awaitingApproval: true });
      expect(await period()).toEqual({ retentionDays: 60, pendingDays: 1 });
      await expect(save(kavita, 90)).rejects.toMatchObject({
        code: 'errors.attendance.retentionPending',
      });
      const asked = await request();
      await expect(as(kavita, (s) => approveRequest(s, asked.id))).rejects.toMatchObject({
        code: 'errors.approvals.makerChecker',
      });
      // While the shorter period waits, the sweep still works to the longer one in force: a
      // position older than one day and younger than sixty stays.
      const [young] = await t.client.db
        .insert(attendancePunches)
        .values({
          orgId: t.orgId,
          personId: sameerId,
          punchedAt: ist('2026-10-20', '09:00'),
          direction: 'in',
          source: 'web',
          idempotencyKey: 'pending-period',
        })
        .returning();
      await t.client.db.insert(attendancePositions).values({
        orgId: t.orgId,
        personId: sameerId,
        punchId: young!.id,
        workDate: '2026-10-20',
        latitude: OFFICE.lat,
        longitude: OFFICE.lng,
        accuracyM: 5,
        capturedAt: ist('2026-10-20', '09:00'),
      });
      const held = async () =>
        (
          await t.client.db
            .select()
            .from(attendancePositions)
            .where(eq(attendancePositions.punchId, young!.id))
        ).length;
      const now = ist('2026-11-30', '09:00');
      await runLocationRetentionSweep(t.client.db, { now });
      expect(await held()).toBe(1);
      await as(second, (s) => rejectRequest(s, asked.id, { comment: 'Too short' }));
      expect(await period()).toEqual({ retentionDays: 60, pendingDays: null });

      await save(kavita, 30);
      const again = await request();
      await as(second, (s) => approveRequest(s, again.id));
      expect(await period()).toEqual({ retentionDays: 30, pendingDays: null });
    });
  });
});
