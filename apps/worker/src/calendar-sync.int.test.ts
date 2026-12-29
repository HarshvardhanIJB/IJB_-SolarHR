import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from '@solarhr/db/orm';
import {
  auditLog,
  calendarSyncItems,
  calendarSyncPeople,
  calendarSyncSettings,
  employments,
  interviews,
  jobOpenings,
  requisitions,
  learningNominations,
  learningSessions,
  learningTrainings,
  leaveRequests,
  notifications,
  rateLimits,
  users,
  type Database,
} from '@solarhr/db';
import {
  AccessDeniedError,
  businessDate,
  calendarSyncOverview,
  ConflictError,
  createGraphCalendarWriter,
  createStandInCalendarWriter,
  myCalendarSync,
  requestCalendarCheck,
  retryCalendarEntries,
  runCalendarSync,
  saveCalendarSyncSettings,
  setMyCalendarSync,
  WORKER_NOT_SET_UP,
  withScope,
  type CalendarWriter,
  type ScopedSession,
} from '@solarhr/core';
import { storeDocument } from '@solarhr/core/documents';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { startFakeGraph, type FakeGraph } from '@solarhr/core/testing/graph';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { seedLeaveForTest } from '@solarhr/module-leave/testing';
import { registerOrgModule } from '@solarhr/module-org';
import {
  APPLICATION_CONSENT,
  cancelInterview,
  RESUME_OWNER_TYPE,
  rescheduleInterview,
  scheduleInterview,
  submitApplication,
  type SubmitApplicationInput,
} from '@solarhr/module-recruitment';
import { createCandidate, seedRecruitmentForTest } from '@solarhr/module-recruitment/testing';
import { calendarSources } from './calendar-jobs';

/*
 * Writing people's own items into their Microsoft 365 calendar, against a fake on this machine.
 * All people, words, keys and figures are invented.
 */

registerOrgModule();
const gate = await databaseTestGate();

const SLUG = 'quality-engineer-ahmedabad-demo';
const CONFIG = {
  tenantId: 'demo-tenant.example.com',
  clientId: 'client-id-demo-9f8e',
  clientSecret: 'client-secret-demo-do-not-show',
};
/** Things seeded beside what is read, none of which may ever leave. */
const REASON = 'Invented private reason, salary 1234567';
const PAY = 98765431;
const CANDIDATE = 'Asha Demo-Applicant';

const DAY = 24 * 60 * 60 * 1000;
const inDays = (n: number) => businessDate('Asia/Kolkata', new Date(Date.now() + n * DAY));
const next = (date: string) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + DAY).toISOString().slice(0, 10);

describe.skipIf(!gate.available)('staff calendars in Microsoft 365 (database)', () => {
  let t: SeededTestDatabase;
  let db: Database;
  let storage: TestObjectStore;
  let fake: FakeGraph;
  let writer: CalendarWriter;
  let openingTitle: string;
  let candidatePhone: string;
  let interviewId: string;
  let trainingSession: string;
  let leaveId: string;
  let clock = 0;
  const logged: string[] = [];

  const mailboxes = new Map<string, string>();
  const mailbox = (key: string) => mailboxes.get(key)!;
  const as = async <R>(key: string, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db, await t.actor(key), work);
  const sync = (using: CalendarWriter | null = writer) =>
    runCalendarSync(db, {
      writer: using,
      sources: calendarSources,
      now: () => new Date(Date.now() + clock),
    });
  const turn = (enabled: boolean, holidays = false) =>
    as('admin', (s) => saveCalendarSyncSettings(s, { enabled, holidays }));
  const items = () => db.select().from(calendarSyncItems);
  const settings = async () => (await db.select().from(calendarSyncSettings))[0]!;
  const subjects = () =>
    fake
      .events()
      .map((e) => String(e.fields['subject']))
      .sort();
  const eventOf = (subject: string) => fake.events().find((e) => e.fields['subject'] === subject)!;
  const noticesOf = async (key: string, event: string) =>
    (
      await db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, t.userId(key)), eq(notifications.eventKey, event)))
    ).length;

  const leave = async (person: string, date: string, status = 'approved') => {
    const { rows } = await t.client.pool.query<{ type: string; version: string }>(
      `select leave_type_id as type, id as version from leave_type_versions where org_id = $1 limit 1`,
      [t.orgId],
    );
    const [row] = await db
      .insert(leaveRequests)
      .values({
        orgId: t.orgId,
        personId: t.id(`person:${person}`),
        leaveTypeId: rows[0]!.type,
        leaveTypeVersionId: rows[0]!.version,
        fromDate: date,
        toDate: date,
        milliDays: 1000,
        reason: REASON,
        status,
      })
      .returning({ id: leaveRequests.id });
    return row!.id;
  };

  beforeAll(async () => {
    for (const method of ['info', 'warn', 'error', 'log'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
    t = await createSeededTestDatabase();
    db = t.client.db;
    await seedLeaveForTest(t);
    await seedRecruitmentForTest(t);
    storage = await createTestObjectStore();
    for (const key of ['employee', 'manager', 'interviewer', 'hradmin']) {
      const [user] = await db
        .select()
        .from(users)
        .where(eq(users.id, t.userId(key)));
      mailboxes.set(key, user!.email.toLowerCase());
    }
    fake = await startFakeGraph({ mailboxes: [...mailboxes.values()] });

    const candidate = await createCandidate(t, CANDIDATE);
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
      fullName: CANDIDATE,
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
    const scheduled = await as('hradmin', (s) =>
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
    if (!scheduled.done) throw new Error('the interview was not scheduled');
    interviewId = scheduled.id;
    const [opening] = await db
      .select({ title: jobOpenings.publicTitle, requisitionId: jobOpenings.requisitionId })
      .from(jobOpenings)
      .where(eq(jobOpenings.slug, SLUG));
    await db
      .update(requisitions)
      .set({ budgetMinPaise: BigInt(PAY), budgetMaxPaise: BigInt(PAY) })
      .where(eq(requisitions.id, opening!.requisitionId));
    openingTitle = opening!.title;

    leaveId = await leave('POS-0005', inDays(10));
    await leave('POS-0005', inDays(20), 'pending');
    await leave('POS-0005', inDays(-10));

    const [training] = await db
      .insert(learningTrainings)
      .values({ orgId: t.orgId, name: 'Working at height', description: REASON })
      .returning({ id: learningTrainings.id });
    const [session] = await db
      .insert(learningSessions)
      .values({
        orgId: t.orgId,
        trainingId: training!.id,
        mode: 'classroom',
        startsAt: new Date(`${inDays(5)}T04:30:00Z`),
        endsAt: new Date(`${inDays(5)}T06:30:00Z`),
        seats: 10,
      })
      .returning({ id: learningSessions.id });
    trainingSession = session!.id;
    await db.insert(learningNominations).values({
      orgId: t.orgId,
      sessionId: trainingSession,
      personId: t.id('person:POS-0005'),
      status: 'nominated',
      nominatedBy: t.userId('hradmin'),
    });
  }, 300_000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await fake?.stop();
    await storage?.cleanup();
    await t?.drop();
  });

  /* Each test starts with the company's switch off and nothing written or queued. */
  beforeEach(async () => {
    await db.delete(calendarSyncItems);
    await db.delete(calendarSyncPeople);
    await db.delete(calendarSyncSettings);
    await db
      .delete(notifications)
      .where(
        inArray(notifications.eventKey, ['core.calendar.first_write', 'core.calendar.sync_paused']),
      );
    await db.delete(rateLimits);
    await fake.reset();
    clock = 0;
    logged.length = 0;
    writer = createGraphCalendarWriter(CONFIG, { fetch: fake.fetch });
  });

  const later = (minutes: number) => {
    clock += minutes * 60_000;
  };

  it('writes nothing while the switch is off', async () => {
    await sync();
    expect(await items()).toEqual([]);
    expect(fake.requests).toEqual([]);
  });

  it('writes each person’s own leave, interviews and training, with these fields only', async () => {
    await turn(true);
    await sync();
    expect(subjects()).toEqual([
      `Interview: ${openingTitle}`,
      `Interview: ${openingTitle}`,
      'Leave',
      'Training: Working at height',
    ]);
    const mine = fake.events().filter((e) => e.mailbox === mailbox('employee'));
    expect(mine).toHaveLength(3);
    expect(eventOf('Leave').mailbox).toBe(mailbox('employee'));
    expect(eventOf('Leave').fields).toEqual({
      subject: 'Leave',
      start: { dateTime: `${inDays(10)}T00:00:00`, timeZone: 'Asia/Kolkata' },
      end: { dateTime: `${next(inDays(10))}T00:00:00`, timeZone: 'Asia/Kolkata' },
      isAllDay: true,
      showAs: 'oof',
      isReminderOn: false,
      sensitivity: 'private',
    });
    expect(eventOf('Training: Working at height').fields).toEqual({
      subject: 'Training: Working at height',
      start: { dateTime: `${inDays(5)}T04:30:00`, timeZone: 'UTC' },
      end: { dateTime: `${inDays(5)}T06:30:00`, timeZone: 'UTC' },
      isAllDay: false,
      showAs: 'busy',
      isReminderOn: false,
      sensitivity: 'private',
    });
    expect(eventOf(`Interview: ${openingTitle}`).fields).toEqual({
      subject: `Interview: ${openingTitle}`,
      start: { dateTime: `${inDays(3)}T04:30:00`, timeZone: 'UTC' },
      end: { dateTime: `${inDays(3)}T05:15:00`, timeZone: 'UTC' },
      isAllDay: false,
      showAs: 'busy',
      isReminderOn: false,
      sensitivity: 'private',
    });
    const sent = fake.requests.map((r) => `${r.path}${r.query} ${r.body}`).join('\n');
    for (const never of [
      'private reason',
      '1234567',
      String(PAY),
      String(PAY / 100),
      'Asha',
      'asha.applicant',
      candidatePhone.slice(3),
      'meet.example.test',
      'Technical interview',
      'Holiday',
      'attendees',
      '"body"',
    ]) {
      expect(sent, never).not.toContain(never);
    }
    const rows = await items();
    expect(rows.every((r) => r.state === 'written' && r.eventId && !r.maybeCreated)).toBe(true);
    // Told once, however often something is written.
    expect(await noticesOf('employee', 'core.calendar.first_write')).toBe(1);
    const calls = fake.graphCalls().length;
    await sync();
    expect(fake.graphCalls()).toHaveLength(calls);
    expect(await noticesOf('employee', 'core.calendar.first_write')).toBe(1);
  });

  it('writes holidays only when that switch is on, and takes them out when it goes off', async () => {
    // The demo holiday calendar is of 2026: read as on a day in the middle of it.
    clock = Date.parse('2026-06-01T06:00:00Z') - Date.now();
    const holidays = () => subjects().filter((s) => /^(Optional h|H)oliday: /.test(s));
    await turn(true);
    await sync();
    expect(holidays()).toEqual([]);
    await turn(true, true);
    await sync();
    const written = holidays().length;
    expect(written).toBeGreaterThan(0);
    expect(holidays()).toContain('Holiday: Independence Day');
    const holiday = eventOf('Holiday: Independence Day');
    expect(holiday.fields).toMatchObject({ isAllDay: true, showAs: 'free' });
    await turn(true, false);
    await sync();
    expect(holidays()).toEqual([]);
    const rows = (await items()).filter((r) => r.kind === 'holiday');
    expect(rows.every((r) => r.state === 'removed')).toBe(true);
    expect(rows).toHaveLength(written);
  });

  it('updates the same entry when the source changes and removes it when cancelled', async () => {
    await turn(true);
    await sync();
    const interview = () => fake.events().find((e) => e.mailbox === mailbox('interviewer'))!;
    const before = interview().id;
    const moved = await as('hradmin', (s) =>
      rescheduleInterview(s, {
        interviewId,
        date: inDays(4),
        time: '15:00',
        durationMinutes: 45,
        mode: 'video',
        videoLink: 'https://meet.example.test/room-1',
      } as never),
    );
    expect(moved.done).toBe(true);
    await sync();
    expect(interview().id).toBe(before);
    expect(interview().fields['start']).toEqual({
      dateTime: `${inDays(4)}T09:30:00`,
      timeZone: 'UTC',
    });

    await as('hradmin', (s) =>
      cancelInterview(s, { interviewId, reason: 'Invented reason', notifyCandidate: false }),
    );
    await db
      .update(leaveRequests)
      .set({ status: 'cancelled' })
      .where(eq(leaveRequests.id, leaveId));
    await db
      .update(learningSessions)
      .set({ status: 'cancelled' })
      .where(eq(learningSessions.id, trainingSession));
    try {
      await sync();
      expect(fake.events()).toEqual([]);
      expect((await items()).map((r) => r.state)).toEqual(Array(4).fill('removed'));
    } finally {
      await db
        .update(interviews)
        .set({ status: 'scheduled' })
        .where(eq(interviews.id, interviewId));
      // A cancelled leave stays cancelled (the database refuses otherwise): book it afresh.
      leaveId = await leave('POS-0005', inDays(10));
      await db
        .update(learningSessions)
        .set({ status: 'scheduled' })
        .where(eq(learningSessions.id, trainingSession));
    }
    // Wanted again: written again.
    await sync();
    expect(subjects()).toEqual([
      `Interview: ${openingTitle}`,
      `Interview: ${openingTitle}`,
      'Leave',
      'Training: Working at height',
    ]);
  });

  it('makes one entry from a create whose reply was lost, and waits as asked on 429', async () => {
    await turn(true);
    fake.fail({ on: 'POST', status: 201, dropReply: true, times: 1 });
    fake.fail({ on: 'POST', status: 429, retryAfter: '600', times: 1 });
    await sync();
    const unsettled = (await items()).filter((r) => r.state === 'pending');
    expect(unsettled.length).toBeGreaterThan(0);
    const [slow] = await db.select().from(calendarSyncPeople).orderBy(calendarSyncPeople.notBefore);
    expect(slow!.notBefore!.getTime() - Date.now()).toBeGreaterThan(590_000);
    later(5);
    await sync();
    // The throttled person is left alone until the time Microsoft gave.
    expect(
      (await items()).filter((r) => r.userId === slow!.userId && r.state === 'pending').length,
    ).toBeGreaterThan(0);
    later(6);
    await sync();
    later(61);
    await sync();
    expect(fake.events()).toHaveLength(4);
    expect((await items()).every((r) => r.state === 'written')).toBe(true);
  });

  it('keeps a missing mailbox to its own person, without trying for ever', async () => {
    await turn(true);
    fake.mailboxes.delete(mailbox('employee'));
    try {
      await sync();
      expect(subjects()).toEqual([`Interview: ${openingTitle}`]);
      const calls = fake.graphCalls().length;
      later(24 * 60);
      await sync();
      expect(fake.graphCalls()).toHaveLength(calls);
      const view = await as('hradmin', (s) => calendarSyncOverview(s));
      expect(view.paused).toBeNull();
      expect(view.written).toBe(1);
      expect(view.people).toMatchObject([{ userId: t.userId('employee'), problem: 'mailbox' }]);
      expect(view.failed.length + view.waiting.length).toBeGreaterThan(0);
      expect((await as('employee', (s) => myCalendarSync(s))).problem).toBe('mailbox');
    } finally {
      fake.mailboxes.add(mailbox('employee'));
    }
    await as('hradmin', (s) => retryCalendarEntries(s));
    await sync();
    expect(fake.events()).toHaveLength(4);
    expect((await as('hradmin', (s) => calendarSyncOverview(s))).people).toEqual([]);
  });

  it('shows the status and code of an answer it does not know, never Microsoft’s words', async () => {
    await turn(true);
    fake.fail({ on: 'POST', status: 404, code: 'SomethingNobodyExpected' });
    await sync();
    const view = await as('hradmin', (s) => calendarSyncOverview(s));
    expect(view.paused).toBeNull();
    expect(view.written).toBe(0);
    expect(view.people.map((p) => p.problem)).toEqual(['mailbox', 'mailbox']);
    for (const person of view.people) {
      expect(person.detail).toContain('404 SomethingNobodyExpected');
      expect(person.detail).not.toContain('fake');
    }
  });

  it('never calls an unknown answer to a create written, and stops trying', async () => {
    await turn(true);
    // Neither the documented yes nor a refusal.
    fake.fail({ on: 'POST', status: 200 });
    await sync();
    expect((await items()).filter((r) => r.state === 'written')).toEqual([]);
    const tried = (await items()).filter((r) => r.attempts > 0);
    expect(tried.length).toBeGreaterThan(0);
    expect(tried.every((r) => r.maybeCreated)).toBe(true);
    expect(tried[0]!.lastError).toBe(
      'Not confirmed as written. Microsoft’s answer was not recognised. Microsoft answered 200 generalException.',
    );
    // An outage's pause has run out by the next run.
    for (let run = 0; run < 12; run += 1) {
      later(61);
      await sync();
    }
    // Every create carried the value that makes a repeat safe, the same one each time.
    const sent = fake
      .graphCalls()
      .filter((r) => r.method === 'POST')
      .map((r) => (JSON.parse(r.body) as { transactionId: string }).transactionId);
    expect(sent.every(Boolean)).toBe(true);
    expect(new Set(sent).size).toBe(4);
    for (const id of new Set(sent)) expect(sent.filter((s) => s === id).length).toBe(2);
    expect((await items()).map((r) => r.state)).toEqual(Array(4).fill('failed'));
  });

  it('does not call an entry taken out when the mailbox does not answer for it', async () => {
    await turn(true);
    await sync();
    fake.mailboxes.delete(mailbox('employee'));
    try {
      await turn(false);
      await sync();
      const rows = (await items()).filter((r) => r.userId === t.userId('employee'));
      expect(rows.filter((r) => r.state === 'removed')).toEqual([]);
      expect(rows.find((r) => r.state === 'failed')!.lastError).toContain(
        'Not confirmed as taken out. No mailbox was found. Microsoft answered 404',
      );
    } finally {
      fake.mailboxes.add(mailbox('employee'));
    }
  });

  it('pauses on two people refused, tells administrators, and resumes on a good check', async () => {
    await turn(true);
    fake.fail({ on: 'graph', status: 403, code: 'ErrorAccessDenied' });
    await sync();
    const paused = await settings();
    expect(paused.pausedAt).not.toBeNull();
    expect(paused.resumeAfter).toBeNull();
    expect(await noticesOf('hradmin', 'core.calendar.sync_paused')).toBe(1);
    // Nobody's mailbox is blamed, and nothing is shown as written.
    expect((await db.select().from(calendarSyncPeople)).filter((p) => p.problem)).toEqual([]);
    expect((await items()).filter((r) => r.state === 'written')).toEqual([]);
    const calls = fake.graphCalls().length;
    later(120);
    await sync();
    expect(fake.graphCalls()).toHaveLength(calls);

    // A check that fails changes nothing.
    await as('hradmin', (s) => requestCalendarCheck(s, 'ready'));
    await sync();
    expect((await settings()).checkError).toContain('Access was refused');
    expect((await settings()).pausedAt).not.toBeNull();

    fake.heal();
    later(1);
    await as('hradmin', (s) => requestCalendarCheck(s, 'ready', new Date(Date.now() + clock)));
    await sync();
    const after = await settings();
    expect(after).toMatchObject({ pausedAt: null, checkError: null });
    expect(subjects()).toContain('Leave');
    expect(subjects()).not.toContain('SolarHR connection check');
    expect((await items()).every((r) => r.state === 'written')).toBe(true);
    expect(await noticesOf('hradmin', 'core.calendar.sync_paused')).toBe(1);
  });

  it('leaves two people outside the group to themselves once a check has passed', async () => {
    await turn(true);
    fake.refused.add(mailbox('employee'));
    fake.refused.add(mailbox('interviewer'));
    await sync();
    expect((await settings()).pausedAt).not.toBeNull();
    later(1);
    await as('hradmin', (s) => requestCalendarCheck(s, 'ready', new Date(Date.now() + clock)));
    await sync();
    expect((await settings()).pausedAt).toBeNull();
    const view = await as('hradmin', (s) => calendarSyncOverview(s));
    expect(view.people.map((p) => p.problem)).toEqual(['denied', 'denied']);
  });

  it('keeps writing after a change of address, and does not call old entries taken out', async () => {
    await turn(true);
    await sync();
    const old = mailbox('employee');
    const fresh = `renamed.${old}`;
    const mine = eq(users.id, t.userId('employee'));
    await db.update(users).set({ email: fresh }).where(mine);
    fake.mailboxes.add(fresh);
    fake.mailboxes.delete(old);
    try {
      await sync();
      // The new address is written at once, whatever the old one answers.
      expect(fake.events().filter((e) => e.mailbox === fresh)).toHaveLength(3);
      // One entry of the old address is tried in each run.
      await sync();
      await sync();
      const earlier = (await items()).filter((r) => r.mailbox === old);
      expect(earlier.map((r) => r.state)).toEqual(Array(3).fill('failed'));
      expect(earlier[0]!.lastError).toContain('earlier address');
      expect((await settings()).pausedAt).toBeNull();
      expect((await db.select().from(calendarSyncPeople)).filter((p) => p.problem)).toEqual([]);
    } finally {
      await db.update(users).set({ email: old }).where(mine);
      fake.mailboxes.add(old);
      fake.mailboxes.delete(fresh);
    }
  });

  it('writes again what a removal with a lost reply took out, when it is wanted again', async () => {
    await turn(true);
    await sync();
    await turn(false);
    fake.fail({ on: 'DELETE', status: 204, dropReply: true, times: 1 });
    await sync();
    await turn(true);
    later(5);
    await sync();
    expect(fake.events()).toHaveLength(4);
    expect((await items()).every((r) => r.state === 'written')).toBe(true);
  });

  it('pauses on a refused sign-in, and never logs, stores or shows a secret', async () => {
    await turn(true);
    fake.fail({ on: 'token', status: 401 });
    await sync();
    expect((await settings()).pausedAt).not.toBeNull();
    const everything = JSON.stringify(
      [
        await items(),
        await settings(),
        await db.select().from(calendarSyncPeople),
        await db.select().from(auditLog),
        await as('hradmin', (s) => calendarSyncOverview(s)),
        logged,
      ],
      (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value),
    );
    for (const secret of [CONFIG.tenantId, CONFIG.clientId, CONFIG.clientSecret, 'fake-token']) {
      expect(everything).not.toContain(secret);
    }
    expect(everything).toContain('AADSTS7000215');
  });

  it('keeps entries waiting on a site that is not set up', async () => {
    await turn(true);
    await sync(null);
    expect((await items()).map((r) => r.state)).toEqual(Array(4).fill('pending'));
    expect(fake.requests).toEqual([]);
    await expect(as('hradmin', (s) => requestCalendarCheck(s, 'not_set_up'))).rejects.toThrow(
      ConflictError,
    );
    // The web service thinks it is set up and the worker is not: the check is answered.
    await as('hradmin', (s) => requestCalendarCheck(s, 'ready'));
    await sync(null);
    expect((await settings()).checkError).toBe(WORKER_NOT_SET_UP);
  });

  it('sends nothing through a stand-in, and a real writer then writes what it had not', async () => {
    await turn(true);
    const standIn = createStandInCalendarWriter();
    await sync(standIn);
    expect(standIn.calls).toHaveLength(4);
    expect(fake.requests).toEqual([]);
    await sync();
    expect(fake.events()).toHaveLength(4);
  });

  it('takes out what is to come when a person or the company turns it off', async () => {
    await turn(true);
    await sync();
    await as('employee', (s) => setMyCalendarSync(s, false));
    await sync();
    expect(fake.events().map((e) => e.mailbox)).toEqual([mailbox('interviewer')]);
    await as('employee', (s) => setMyCalendarSync(s, true));
    await sync();
    expect(fake.events()).toHaveLength(4);
    await turn(false);
    await sync();
    expect(fake.events()).toEqual([]);
    await expect(as('employee', (s) => setMyCalendarSync(s, false))).rejects.toThrow(ConflictError);
  });

  it('takes out a leaver’s entries to come and writes nothing more', async () => {
    await turn(true);
    await sync();
    const spell = and(
      eq(employments.orgId, t.orgId),
      eq(employments.personId, t.id('person:POS-0005')),
    );
    await db
      .update(employments)
      .set({ endDate: inDays(-1) })
      .where(spell);
    try {
      await sync();
      expect(fake.events().map((e) => e.mailbox)).toEqual([mailbox('interviewer')]);
      await leave('POS-0005', inDays(30));
      const calls = fake.graphCalls().length;
      await sync();
      expect(fake.graphCalls()).toHaveLength(calls);
    } finally {
      await db.update(employments).set({ endDate: null }).where(spell);
      await t.client.pool.query(`delete from leave_requests where from_date = $1`, [inDays(30)]);
    }
  });

  it('gives the switch and the check to administrators only, for their own mailbox', async () => {
    for (const who of ['employee', 'manager']) {
      const refused: ((s: ScopedSession) => Promise<unknown>)[] = [
        (s: ScopedSession) => calendarSyncOverview(s),
        (s: ScopedSession) => saveCalendarSyncSettings(s, { enabled: true, holidays: false }),
        (s: ScopedSession) => requestCalendarCheck(s, 'ready'),
        (s: ScopedSession) => retryCalendarEntries(s),
      ];
      for (const work of refused) {
        await expect(as(who, work)).rejects.toThrow(AccessDeniedError);
      }
    }
    // The HR administrator looks after the screen but does not decide who can see what.
    await expect(
      as('hradmin', (s) => saveCalendarSyncSettings(s, { enabled: true, holidays: false })),
    ).rejects.toThrow(AccessDeniedError);
    expect(await db.select().from(calendarSyncSettings)).toEqual([]);
    await as('hradmin', (s) => requestCalendarCheck(s, 'ready'));
    expect((await settings()).checkRequestedBy).toBe(t.userId('hradmin'));
    await sync();
    expect(
      new Set(fake.graphCalls().map((r) => decodeURIComponent(r.path.split('/')[3]!))),
    ).toEqual(new Set([mailbox('hradmin')]));
    expect((await settings()).checkError).toBeNull();
    expect(await items()).toEqual([]);
    const audited = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'calendar.sync.check'));
    expect(audited.length).toBeGreaterThan(0);
  });
});
