import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from '@solarhr/db/orm';
import {
  auditLog,
  calendarFeeds,
  employments,
  learningNominations,
  learningSessions,
  learningTrainings,
  leaveRequests,
  orgs,
  type Database,
} from '@solarhr/db';
import { businessDate, withScope } from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import { registerOrgModule } from '@solarhr/module-org';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  scheduleInterview,
  submitApplication,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import { createCandidate, seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';
import { appRouter } from '../routers/_app';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { readCalendarFeed } from './feed';
import { respondToFeed } from './route';

/*
 * The calendar subscription: what goes in it, what never does, and everything that stops it.
 * All people and words are invented.
 */

registerOrgModule();
const gate = await databaseTestGate();
const createCaller = createCallerFactory(appRouter);

const SLUG = 'quality-engineer-ahmedabad-demo';
/** The feed is read as on this day, in the year of the demo holiday calendar. */
const NOW = new Date('2026-06-01T06:00:00Z');
const inDays = (n: number) =>
  businessDate('Asia/Kolkata', new Date(Date.now() + n * 24 * 60 * 60 * 1000));

describe.skipIf(!gate.available)('calendar feed (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let openingTitle: string;
  let candidatePhone: string;

  const contextFor = (session: SessionUser | null, ipAddress = '10.7.7.7'): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress },
  });
  const as = (key: string) =>
    createCaller(
      contextFor({
        userId: t.userId(key),
        orgId: t.orgId,
        userType: key === 'candidate' ? 'candidate' : 'staff',
        twoFactorEnabled: true,
      }),
    );
  const newToken = async (key = 'employee') => {
    const { url } = await as(key).calendarFeed.newAddress();
    return new URL(url).pathname.split('/')[3]!;
  };
  const read = (token: string) => readCalendarFeed(db, { token, now: NOW });
  const bodyOf = async (token: string) => {
    const reply = await read(token);
    if (reply.status !== 200) throw new Error(`status ${reply.status}`);
    return reply.body.replaceAll('\r\n ', '');
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    db = t.client.db;
    await db.update(orgs).set({ requireStaffMfa: false }).where(eq(orgs.id, t.orgId));
    await seedLeaveForTest(t);
    await seedRecruitmentForTest(t);
    storage = await createTestObjectStore();
    // Off unless the company turns it on.
    await as('admin').notifications.delivery.setCalendarAddresses({ offered: true });

    // Leave: one approved of the person's own, one still pending, one of a colleague.
    const { rows } = await t.client.pool.query<{ type: string; version: string }>(
      `select leave_type_id as type, id as version from leave_type_versions where org_id = $1 limit 1`,
      [t.orgId],
    );
    const leave = (person: string, date: string, status: string) =>
      db.insert(leaveRequests).values({
        orgId: t.orgId,
        personId: t.id(`person:${person}`),
        leaveTypeId: rows[0]!.type,
        leaveTypeVersionId: rows[0]!.version,
        fromDate: date,
        toDate: date,
        milliDays: 1000,
        reason: 'Invented private reason',
        status,
      });
    await leave('POS-0005', '2026-07-06', 'approved');
    await leave('POS-0005', '2026-07-13', 'pending');
    await leave('POS-0004', '2026-07-20', 'approved');

    // Training: one booking held, one withdrawn.
    const training = async (name: string, status: 'nominated' | 'withdrawn') => {
      const [row] = await db
        .insert(learningTrainings)
        .values({ orgId: t.orgId, name })
        .returning({ id: learningTrainings.id });
      const [session] = await db
        .insert(learningSessions)
        .values({
          orgId: t.orgId,
          trainingId: row!.id,
          mode: 'classroom',
          startsAt: new Date('2026-07-10T04:30:00Z'),
          endsAt: new Date('2026-07-10T06:30:00Z'),
          seats: 10,
        })
        .returning({ id: learningSessions.id });
      await db.insert(learningNominations).values({
        orgId: t.orgId,
        sessionId: session!.id,
        personId: t.id('person:POS-0005'),
        status,
        nominatedBy: t.userId('hradmin'),
      });
    };
    await training('Working at height', 'nominated');
    await training('Withdrawn booking', 'withdrawn');

    // An interview the person is on the panel of.
    const candidate = await createCandidate(t, 'Asha Demo-Applicant');
    candidatePhone = candidate.phone;
    const resume = await withScope(db, await candidate.actor(), async (s) => {
      const { document } = await storeDocument(
        s,
        {
          typeKey: 'resume',
          ownerEntityType: RESUME_OWNER_TYPE,
          ownerEntityId: candidate.id,
          subjectUserId: candidate.id,
          title: 'Resume',
          fileName: 'resume.pdf',
          mediaType: 'application/pdf',
          bytes: Buffer.concat([Buffer.from('%PDF-1.4\n% invented\n'), Buffer.alloc(64, 32)]),
        },
        { store: storage.store },
      );
      return document.id;
    });
    const application = await submitApplication(db, await candidate.actor(), {
      slug: SLUG,
      fullName: 'Asha Demo-Applicant',
      email: 'asha.applicant@example.com',
      totalExperienceYears: 4,
      currentLocation: 'Pune',
      noticePeriodDays: 30,
      solarExperience: true,
      solarExperienceYears: 2,
      experienceSummary: 'Quality checks on rooftop plants.',
      resumeDocumentId: resume,
      consentAccepted: true,
      consentVersion: APPLICATION_CONSENT.version,
    } as SubmitApplicationInput);
    const scheduled = await withScope(db, await t.actor('hradmin'), (s) =>
      scheduleInterview(s, {
        applicationId: application.id,
        roundName: 'Technical interview',
        date: inDays(3),
        time: '10:00',
        durationMinutes: 45,
        mode: 'video',
        videoLink: 'https://meet.example.test/room-1',
        panel: [
          { userId: t.userId('interviewer'), isLead: true },
          { userId: t.userId('employee') },
        ],
      } as never),
    );
    expect(scheduled.done).toBe(true);
    const title = await t.client.pool.query<{ title: string }>(
      `select public_title as title from job_openings where slug = $1`,
      [SLUG],
    );
    openingTitle = title.rows[0]!.title;
  }, 300_000);
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  it('holds the person’s own leave, holidays, interviews and training, and nothing private', async () => {
    const body = await bodyOf(await newToken());
    for (const expected of [
      'SUMMARY:Leave\r\n',
      'DTSTART;VALUE=DATE:20260706',
      'SUMMARY:Holiday: Independence Day',
      'SUMMARY:Optional holiday: Demo Harvest Day',
      `SUMMARY:Interview: ${openingTitle}`,
      'SUMMARY:Training: Working at height',
    ]) {
      expect(body).toContain(expected);
    }
    for (const never of [
      // Older than the feed keeps.
      'Republic Day',
      'private reason',
      '20260713',
      '20260720',
      'Withdrawn booking',
      'Asha',
      'asha.applicant',
      candidatePhone.slice(3),
      'meet.example.test',
      'DESCRIPTION',
      'LOCATION',
      'ATTENDEE',
    ]) {
      expect(body, never).not.toContain(never);
    }
  });

  it('gives a colleague their own calendar, not this one', async () => {
    const body = await bodyOf(await newToken('manager'));
    expect(body).toContain('20260720');
    expect(body).not.toContain('20260706');
    expect(body).not.toContain('Working at height');
    expect(body).not.toContain(openingTitle);
  });

  it('answers the address itself with a calendar, without any sign-in', async () => {
    const token = await newToken();
    const response = await respondToFeed(contextFor(null), token);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/calendar');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
  });

  it('dies at once when renewed or turned off', async () => {
    const first = await newToken();
    const second = await newToken();
    expect((await read(first)).status).toBe(404);
    expect((await read(second)).status).toBe(200);
    await as('employee').calendarFeed.turnOff();
    expect((await read(second)).status).toBe(404);
  });

  it('reads as ended once the person has left, before any calendar app asks', async () => {
    await newToken();
    const spell = and(
      eq(employments.orgId, t.orgId),
      eq(employments.personId, t.id('person:POS-0005')),
    );
    await db.update(employments).set({ endDate: '2025-01-31' }).where(spell);
    try {
      expect(await as('employee').calendarFeed.status()).toMatchObject({
        issuedAt: null,
        ended: { by: 'exit' },
      });
    } finally {
      await db.update(employments).set({ endDate: null }).where(spell);
    }
  });

  it('dies for good when the person has left', async () => {
    const token = await newToken();
    const spell = and(
      eq(employments.orgId, t.orgId),
      eq(employments.personId, t.id('person:POS-0005')),
    );
    await db.update(employments).set({ endDate: '2026-05-31' }).where(spell);
    try {
      expect((await read(token)).status).toBe(404);
    } finally {
      await db.update(employments).set({ endDate: null }).where(spell);
    }
    expect((await read(token)).status).toBe(404);
    const [feed] = await db
      .select()
      .from(calendarFeeds)
      .where(eq(calendarFeeds.userId, t.userId('employee')));
    expect(feed).toMatchObject({ endedBy: 'exit' });
    const audited = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.action, 'calendar.feed.off'), eq(auditLog.entityId, t.userId('employee'))),
      );
    expect(audited.length).toBeGreaterThan(0);
  });

  it('limits how often one address is read', async () => {
    const token = await newToken();
    expect((await read(token)).status).toBe(200);
    await t.client.pool.query(`update rate_limits set count = 60 where key like 'calendar-feed:%'`);
    const refused = await respondToFeed(contextFor(null), token);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('writes nothing for addresses that are not one, whatever the caller claims to be', async () => {
    const counters = async () =>
      (await t.client.pool.query(`select key from rate_limits`)).rows.length;
    const before = await counters();
    for (let i = 0; i < 1000; i += 1) {
      const forged = `10.${i % 250}.${(i * 7) % 250}.${i % 200}`;
      const response = await respondToFeed(contextFor(null, forged), String(i).padStart(43, 'z'));
      expect(response.status).toBe(404);
    }
    expect(await counters()).toBe(before);
  }, 60_000);

  it('gives nobody but an administrator the delivery screen or its actions', async () => {
    const template = { eventKey: 'core.notifications.test', channel: 'sms' as const };
    for (const who of ['employee', 'manager']) {
      const d = as(who).notifications.delivery;
      const calls: [string, () => Promise<unknown>][] = [
        ['overview', () => d.overview()],
        ['failed', () => d.failed({ channel: 'sms', reason: 'x' })],
        ['resend', () => d.resend({ id: '00000000-0000-4000-8000-000000000001' })],
        ['saveTemplate', () => d.saveTemplate({ ...template, templateId: 'x', variables: [] })],
        ['removeTemplate', () => d.removeTemplate(template)],
        ['sendTest', () => d.sendTest({ channel: 'email' })],
        ['setCalendarAddresses', () => d.setCalendarAddresses({ offered: false })],
      ];
      for (const [name, run] of calls) {
        await expect(run(), `${who} ${name}`).rejects.toMatchObject({ code: 'FORBIDDEN' });
      }
    }
  });

  it('does not exist while the company has it switched off', async () => {
    const token = await newToken();
    const admin = as('admin').notifications.delivery;
    // HR may look after messages, not decide who can read what.
    await expect(
      as('hradmin').notifications.delivery.setCalendarAddresses({ offered: false }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await admin.setCalendarAddresses({ offered: false });
    const counters = async () =>
      (await t.client.pool.query(`select key from rate_limits`)).rows.length;
    const before = await counters();
    // Exactly as an address that never was.
    const live = await respondToFeed(contextFor(null), token);
    const unknown = await respondToFeed(contextFor(null), 'y'.repeat(43));
    expect([live.status, await live.text()]).toEqual([unknown.status, await unknown.text()]);
    expect(live.status).toBe(404);
    expect(await counters()).toBe(before);

    const mine = as('employee').calendarFeed;
    for (const call of [() => mine.status(), () => mine.newAddress(), () => mine.turnOff()]) {
      await expect(call()).rejects.toMatchObject({ message: 'errors.calendar.notOffered' });
    }
    await admin.setCalendarAddresses({ offered: true });
    expect((await read(token)).status).toBe(404);
  });

  it('is not offered to a candidate or a signed-out caller', async () => {
    await expect(as('candidate').calendarFeed.newAddress()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(createCaller(contextFor(null)).calendarFeed.status()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
  });
});
