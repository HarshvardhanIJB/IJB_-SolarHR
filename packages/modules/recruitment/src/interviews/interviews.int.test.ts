import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { storeDocument } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import { approveRequest, businessDate, resendDelivery, withScope, type Actor } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { registerOrgModule } from '@solarhr/module-org';
import {
  APPLICATION_CONSENT,
  RESUME_OWNER_TYPE,
  addReference,
  amendScorecard,
  cancelInterview,
  checkApplicantAnswers,
  getApplicationScreening,
  getBoard,
  getFeedback,
  getCandidateInvite,
  getPanelCandidate,
  getStaffInvite,
  listBackgroundChecks,
  listInterviews,
  listMyInterviews,
  listMyInterviewsAsCandidate,
  listReferences,
  listScreeningQuestions,
  listDecisions,
  markNoShow,
  moveApplication,
  proposeDecision,
  recordBackgroundConsent,
  recordReferenceOutcome,
  rescheduleInterview,
  respondToInterview,
  saveScorecardDraft,
  saveScreeningQuestions,
  scheduleInterview,
  sendAssessment,
  setReferencesRequired,
  startBackgroundCheck,
  submitApplication,
  submitScorecard,
  listRounds,
  saveRound,
  withdrawDecision,
  type SubmitApplicationInput,
} from '../index';
import { addDaysISO } from '../util';
import {
  createCandidate,
  createStaffWithRole,
  seedRecruitmentForTest,
  type TestStaff,
} from '../testing';

registerOrgModule();
const gate = await databaseTestGate();

const errorOf = (promise: Promise<unknown>) =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
const codeOf = async (promise: Promise<unknown>) => {
  const error = await errorOf(promise);
  return error instanceof Error ? ((error as { code?: string }).code ?? error.message) : undefined;
};

const SLUG = 'quality-engineer-ahmedabad-demo';
const pdf = () =>
  Buffer.concat([Buffer.from('%PDF-1.4\n% invented resume for tests\n'), Buffer.alloc(64, 32)]);

describe.skipIf(!gate.available)('interviews, scorecards, screening and checks (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let openingId: string;
  let reasonId: string;
  let qaManager: TestStaff;
  let engManager: TestStaff;
  let approver: TestStaff;
  let checkReader: TestStaff;
  const apps: Record<
    string,
    { id: string; candidate: Awaited<ReturnType<typeof createCandidate>> }
  > = {};
  // The organisation's date, not the UTC one: the test must pass at any hour.
  const day = (offset: number) => addDaysISO(businessDate('Asia/Kolkata'), offset);

  const as = async <R>(
    who: string | TestStaff | Actor,
    work: Parameters<typeof withScope<R>>[2],
  ) => {
    const actor =
      typeof who === 'string' ? await t.actor(who) : 'actor' in who ? await who.actor() : who;
    return withScope(t.client.db, actor, work);
  };
  const q = async <R = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    (await t.client.pool.query(sql, params)).rows as R[];
  const uid = (key: string) => t.userId(key);

  const apply = async (key: string, name: string, extra: Partial<SubmitApplicationInput> = {}) => {
    const candidate = await createCandidate(t, name);
    const resume = await withScope(t.client.db, await candidate.actor(), async (s) => {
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
          bytes: pdf(),
        },
        { store: storage.store },
      );
      return document.id;
    });
    const result = await submitApplication(t.client.db, await candidate.actor(), {
      slug: SLUG,
      fullName: name,
      email: `${key}@example.test`,
      totalExperienceYears: 4,
      currentLocation: 'Pune',
      noticePeriodDays: 30,
      solarExperience: true,
      solarExperienceYears: 2,
      experienceSummary: 'Quality checks on rooftop plants.',
      resumeDocumentId: resume,
      consentAccepted: true,
      consentVersion: APPLICATION_CONSENT.version,
      ...extra,
    } as SubmitApplicationInput);
    apps[key] = { id: result.id, candidate };
    return result;
  };

  const stageKind = async (key: string) =>
    (
      await q<{ kind: string }>(
        `select s.kind from application_pipeline p join opening_stages s on s.id = p.stage_id where p.application_id = $1`,
        [apps[key]!.id],
      )
    )[0]!.kind;

  const schedule = (who: string | TestStaff, key: string, over: Record<string, unknown> = {}) =>
    as(who, (s) =>
      scheduleInterview(s, {
        applicationId: apps[key]!.id,
        roundName: 'Technical interview',
        date: day(3),
        time: '10:00',
        durationMinutes: 45,
        mode: 'video',
        videoLink: 'https://meet.example.test/room-1',
        panel: [{ userId: uid('interviewer'), isLead: true }, { userId: uid('employee') }],
        ...over,
      } as never),
    );

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedRecruitmentForTest(t);
    storage = await createTestObjectStore();
    qaManager = await createStaffWithRole(t, {
      name: 'Qadir Demo-Quality',
      roleKey: 'hiring_manager',
      scope: { department: 'QA' },
    });
    engManager = await createStaffWithRole(t, {
      name: 'Esha Demo-Engineering',
      roleKey: 'hiring_manager',
      scope: { department: 'ENG' },
    });
    approver = await createStaffWithRole(t, { name: 'Anil Demo-Approver', roleKey: 'hr_admin' });
    await t.client.pool.query(
      `insert into roles (org_id, key, name) values ($1, 'check_reader', 'Check reader')`,
      [t.orgId],
    );
    await t.client.pool.query(
      `insert into role_permissions (org_id, role_id, permission)
       select $1, r.id, p from roles r, unnest(array['recruitment.application.read','recruitment.check.read']) p
        where r.org_id = $1 and r.key = 'check_reader'`,
      [t.orgId],
    );
    checkReader = await createStaffWithRole(t, {
      name: 'Chaya Demo-Reader',
      roleKey: 'check_reader',
    });
    openingId = (await q<{ id: string }>(`select id from job_openings where slug = $1`, [SLUG]))[0]!
      .id;
    reasonId = (
      await q<{ id: string }>(`select id from rejection_reasons where org_id = $1 limit 1`, [
        t.orgId,
      ])
    )[0]!.id;
    for (const [key, name] of [
      ['asha', 'Asha Demo-Applicant'],
      ['bina', 'Bina Demo-Applicant'],
      ['chetan', 'Chetan Demo-Applicant'],
      ['dev', 'Dev Demo-Applicant'],
    ] as const) {
      await apply(key, name);
    }
  }, 180_000);
  afterAll(async () => {
    await storage?.cleanup();
    await t?.drop();
  });

  // ── rounds and scheduling ──────────────────────────────────────────────────────────────────────

  it('copies the default rounds into an opening the first time and lets HR edit them as data', async () => {
    const rounds = await as('hradmin', (s) => listRounds(s, openingId));
    expect(rounds.map((r) => [r.name, r.mode])).toEqual([
      ['Screening call', 'phone'],
      ['Technical interview', 'video'],
      ['Final interview', 'in_person'],
    ]);
    const { id } = await as('hradmin', (s) =>
      saveRound(s, null, {
        openingId,
        name: 'Plant visit',
        durationMinutes: 90,
        mode: 'in_person',
      }),
    );
    expect((await as('hradmin', (s) => listRounds(s, openingId))).some((r) => r.id === id)).toBe(
      true,
    );
    expect(
      await codeOf(
        as('interviewer', (s) =>
          saveRound(s, null, { openingId, name: 'Nope', durationMinutes: 30, mode: 'phone' }),
        ),
      ),
    ).toBeDefined();
  });

  it('schedules with a panel, moves the card to the interview stage, tells the panel and the candidate, and audits it', async () => {
    const result = await schedule('hradmin', 'asha');
    expect(result.done).toBe(true);
    const id = (result as { id: string }).id;
    const [row] = await q<{
      uid: string;
      sequence: number;
      status: string;
      time_zone: string;
      starts_at: Date;
    }>(`select uid, sequence, status, time_zone, starts_at from interviews where id = $1`, [id]);
    expect(row).toMatchObject({ sequence: 0, status: 'scheduled', time_zone: 'Asia/Kolkata' });
    expect(row!.uid).toBe(`${id}@interviews.solarhr`);
    // 10:00 on the organisation's wall clock is 04:30 UTC.
    expect(row!.starts_at.toISOString().slice(11, 16)).toBe('04:30');
    expect(await stageKind('asha')).toBe('interview');
    expect(
      (await q(`select 1 from interview_panel_members where interview_id = $1`, [id])).length,
    ).toBe(2);
    const notified = await q<{ user_id: string }>(
      `select user_id from notifications where event_key = 'recruitment.interview.scheduled'`,
    );
    expect(notified.map((n) => n.user_id).sort()).toEqual(
      [uid('employee'), uid('interviewer')].sort(),
    );
    const messages = await q<{ purpose: string; body: string }>(
      `select purpose, body from candidate_messages where application_id = $1`,
      [apps.asha!.id],
    );
    expect(
      messages.some(
        (m) => m.purpose === 'interview_invite' && m.body.includes('meet.example.test'),
      ),
    ).toBe(true);
    const audit = await q(
      `select 1 from audit_log where action = 'recruitment.interview.schedule' and entity_id = $1`,
      [id],
    );
    expect(audit.length).toBe(1);
    expect((result as { candidateNotice: string }).candidateNotice).toBe('sent');
  });

  it('refuses a panel member without the participate permission and a past time, and needs a place for the mode', async () => {
    expect(
      await codeOf(schedule('hradmin', 'bina', { panel: [{ userId: checkReader.id }] })),
    ).toBeDefined();
    expect(await codeOf(schedule('hradmin', 'bina', { date: day(-1) }))).toBeDefined();
    expect(
      await codeOf(
        schedule('hradmin', 'bina', {
          mode: 'in_person',
          location: undefined,
          videoLink: undefined,
        }),
      ),
    ).toBeDefined();
    expect(
      await codeOf(schedule('hradmin', 'bina', { videoLink: 'javascript:alert(1)' })),
    ).toBeDefined();
    expect(await stageKind('bina')).toBe('new');
  });

  it('warns about panel and candidate conflicts and writes nothing until they are acknowledged', async () => {
    const before = (await q(`select 1 from interviews`)).length;
    const clash = await schedule('hradmin', 'bina', { time: '10:30' });
    expect(clash.done).toBe(false);
    expect(clash.conflicts.map((c) => c.kind)).toContain('panel');
    expect(clash.conflicts.some((c) => c.personName)).toBe(true);
    expect((await q(`select 1 from interviews`)).length).toBe(before);
    const ok = await schedule('hradmin', 'bina', { time: '10:30', acknowledgeConflicts: true });
    expect(ok.done).toBe(true);
    // Back to back is not a conflict.
    const free = await schedule('hradmin', 'chetan', { time: '11:15' });
    expect(free.done).toBe(true);
  });

  it('reschedules with the same UID and a higher sequence, asks the candidate again, and cancels with a reason', async () => {
    const { id } = (
      await q<{ id: string }>(`select id from interviews where application_id = $1`, [
        apps.asha!.id,
      ])
    )[0]!;
    const moved = await as('hradmin', (s) =>
      rescheduleInterview(s, {
        interviewId: id,
        date: day(4),
        time: '15:00',
        reason: 'Panel clash',
      } as never),
    );
    expect(moved.done).toBe(true);
    const [row] = await q<{ uid: string; sequence: number; candidate_response: string }>(
      `select uid, sequence, candidate_response from interviews where id = $1`,
      [id],
    );
    expect(row).toMatchObject({
      uid: `${id}@interviews.solarhr`,
      sequence: 1,
      candidate_response: 'pending',
    });
    const invite = await as('hradmin', (s) => getStaffInvite(s, id));
    expect(invite.ics).toContain('METHOD:REQUEST');
    expect(invite.ics).toContain('SEQUENCE:1');
    expect(invite.ics).toContain(`UID:${id}@interviews.solarhr`);
    expect(invite.ics).toContain('DTSTART:');
    expect(
      await q(`select 1 from notifications where event_key = 'recruitment.interview.rescheduled'`),
    ).not.toHaveLength(0);

    // A different interview to cancel.
    const other = await schedule('hradmin', 'dev', { date: day(6), time: '11:00' });
    const otherId = (other as { id: string }).id;
    expect(
      await codeOf(
        as('hradmin', (s) => cancelInterview(s, { interviewId: otherId, reason: 'x' } as never)),
      ),
    ).toBeDefined();
    await as('hradmin', (s) =>
      cancelInterview(s, { interviewId: otherId, reason: 'Position on hold' }),
    );
    const cancelled = await as('hradmin', (s) => getStaffInvite(s, otherId));
    expect(cancelled.ics).toContain('METHOD:CANCEL');
    expect(cancelled.ics).toContain('STATUS:CANCELLED');
    expect(cancelled.ics).toContain('SEQUENCE:1');
    expect(
      await codeOf(
        as('hradmin', (s) =>
          rescheduleInterview(s, { interviewId: otherId, date: day(7), time: '11:00' } as never),
        ),
      ),
    ).toBeDefined();
    const events = await q<{ kind: string }>(
      `select kind from interview_events where interview_id = $1 order by created_at`,
      [otherId],
    );
    expect(events.map((e) => e.kind)).toEqual(['scheduled', 'cancelled']);
  });

  it('records a no-show as an audited status change and lets it be scheduled again', async () => {
    const { id } = (
      await q<{ id: string }>(`select id from interviews where application_id = $1`, [
        apps.chetan!.id,
      ])
    )[0]!;
    await as('hradmin', (s) => markNoShow(s, id, 'Did not join'));
    expect(
      (await q<{ status: string }>(`select status from interviews where id = $1`, [id]))[0]!.status,
    ).toBe('no_show');
    expect(
      await q(
        `select 1 from audit_log where action = 'recruitment.interview.no_show' and entity_id = $1`,
        [id],
      ),
    ).toHaveLength(1);
    const again = await as('hradmin', (s) =>
      rescheduleInterview(s, { interviewId: id, date: day(8), time: '12:00' } as never),
    );
    expect(again.done).toBe(true);
    expect(
      (await q<{ status: string }>(`select status from interviews where id = $1`, [id]))[0]!.status,
    ).toBe('scheduled');
  });

  // ── scope and panel-only access ────────────────────────────────────────────────────────────────

  it('keeps interviews inside the viewer’s scope: another department cannot see or schedule them', async () => {
    expect((await as(engManager, (s) => listInterviews(s))).items).toEqual([]);
    expect(
      await codeOf(
        as(engManager, (s) =>
          scheduleInterview(s, {
            applicationId: apps.asha!.id,
            roundName: 'Try',
            date: day(5),
            time: '09:00',
            mode: 'phone',
            panel: [{ userId: uid('interviewer') }],
          } as never),
        ),
      ),
    ).toBeDefined();
    // A hiring manager of the right department may read, but not schedule (no manage permission).
    expect((await as(qaManager, (s) => listInterviews(s))).items.length).toBeGreaterThan(0);
    expect(
      await codeOf(
        as(qaManager, (s) =>
          scheduleInterview(s, {
            applicationId: apps.asha!.id,
            roundName: 'Try',
            date: day(5),
            time: '09:00',
            mode: 'phone',
            panel: [{ userId: uid('interviewer') }],
          } as never),
        ),
      ),
    ).toBeDefined();
  });

  it('shows a panel member only their own interviews and the candidate without phone or e-mail', async () => {
    const mine = await as('interviewer', (s) => listMyInterviews(s));
    expect(mine.items.length).toBeGreaterThan(0);
    expect(mine.items.every((i) => i.panel.some((m) => m.userId === uid('interviewer')))).toBe(
      true,
    );
    const interviewId = mine.items[0]!.id;
    const profile = await as('interviewer', (s) => getPanelCandidate(s, interviewId));
    expect(profile.fullName).toContain('Demo-Applicant');
    expect(profile.contact).toEqual({ phone: null, email: null });
    expect(JSON.stringify(profile)).not.toContain('example.test');
    expect(JSON.stringify(profile)).not.toContain('+91');
    // Someone who is not on the panel gets nothing; HR without the contact permission sees masked values.
    expect(await codeOf(as('payroll', (s) => getPanelCandidate(s, interviewId)))).toBeDefined();
    expect(await codeOf(as(engManager, (s) => getPanelCandidate(s, interviewId)))).toBeDefined();
    expect((await as(engManager, (s) => listMyInterviews(s))).items).toEqual([]);
    const hr = await as('hradmin', (s) => getPanelCandidate(s, interviewId));
    expect(hr.contact.phone).not.toBeNull();
  });

  // ── the candidate ──────────────────────────────────────────────────────────────────────────────

  it('shows the candidate their own interview and lets them confirm or ask for another time (and nobody else)', async () => {
    const mine = await listMyInterviewsAsCandidate(t.client.db, await apps.asha!.candidate.actor());
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      mode: 'video',
      videoLink: 'https://meet.example.test/room-1',
      response: 'pending',
    });
    expect(JSON.stringify(mine)).not.toContain('Lakshmi');
    expect(
      await listMyInterviewsAsCandidate(t.client.db, await apps.bina!.candidate.actor()),
    ).toHaveLength(1);
    const interviewId = mine[0]!.id;
    expect(
      await codeOf(
        respondToInterview(t.client.db, await apps.bina!.candidate.actor(), {
          interviewId,
          response: 'confirmed',
        }),
      ),
    ).toBeDefined();
    await respondToInterview(t.client.db, await apps.asha!.candidate.actor(), {
      interviewId,
      response: 'reschedule_requested',
      note: 'Mornings are hard',
    });
    expect(
      (
        await q<{ candidate_response: string }>(
          `select candidate_response from interviews where id = $1`,
          [interviewId],
        )
      )[0]!.candidate_response,
    ).toBe('reschedule_requested');
    await respondToInterview(t.client.db, await apps.asha!.candidate.actor(), {
      interviewId,
      response: 'confirmed',
    });
    expect(
      (
        await q<{ candidate_response: string }>(
          `select candidate_response from interviews where id = $1`,
          [interviewId],
        )
      )[0]!.candidate_response,
    ).toBe('confirmed');
    const ics = await getCandidateInvite(
      t.client.db,
      await apps.asha!.candidate.actor(),
      interviewId,
    );
    expect(ics.ics).toContain('METHOD:REQUEST');
    expect(ics.ics).not.toContain('interviewer@demo.solarhr.test');
    expect(
      await codeOf(
        getCandidateInvite(t.client.db, await apps.bina!.candidate.actor(), interviewId),
      ),
    ).toBeDefined();
    expect(
      await q(
        `select 1 from notifications where event_key = 'recruitment.interview.candidate_replied'`,
      ),
    ).not.toHaveLength(0);
  });

  // ── scorecards ─────────────────────────────────────────────────────────────────────────────────

  const ratings = (rating: number, note = 'Evidence from the conversation') => ({
    technical_depth: { rating, note },
    problem_solving: { rating, note },
    communication: { rating, note },
    safety_quality: { rating, note },
    ownership: { rating, note },
  });
  let ashaInterview = '';

  it('hides other scorecards until the viewer has submitted theirs, and shows them side by side after', async () => {
    ashaInterview = (
      await q<{ id: string }>(`select id from interviews where application_id = $1`, [
        apps.asha!.id,
      ])
    )[0]!.id;
    // Incomplete or out-of-scale scorecards are refused.
    expect(
      await codeOf(
        as('interviewer', (s) =>
          submitScorecard(s, {
            interviewId: ashaInterview,
            ratings: { technical_depth: { rating: 4, note: '' } },
            recommendation: 'hire',
          } as never),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        as('interviewer', (s) =>
          submitScorecard(s, {
            interviewId: ashaInterview,
            ratings: ratings(9),
            recommendation: 'hire',
          } as never),
        ),
      ),
    ).toBeDefined();
    await as('interviewer', (s) =>
      saveScorecardDraft(s, {
        interviewId: ashaInterview,
        ratings: { technical_depth: { rating: 4, note: 'Solid' } },
      } as never),
    );
    await as('interviewer', (s) =>
      submitScorecard(s, {
        interviewId: ashaInterview,
        ratings: ratings(4),
        recommendation: 'hire',
        summary: 'Good fit',
      } as never),
    );

    // The second interviewer has not submitted: sees nothing of the first one's scorecard.
    const blind = await as('employee', (s) => getFeedback(s, apps.asha!.id));
    expect(blind.viewer.blind).toBe(true);
    expect(blind.interviews[0]!.cards.filter((c) => !c.mine)).toEqual([]);
    expect(blind.interviews[0]!.consolidated!.total).toBe(0);
    expect(JSON.stringify(blind)).not.toContain('Good fit');

    // A reader with the read-all permission who sits on this panel is held to the same rule.
    await as('employee', (s) =>
      submitScorecard(s, {
        interviewId: ashaInterview,
        ratings: ratings(2),
        recommendation: 'no_hire',
        summary: 'Concerns',
      } as never),
    );
    const open = await as('employee', (s) => getFeedback(s, apps.asha!.id));
    const card = open.interviews[0]!;
    expect(card.cards.map((c) => c.recommendation).sort()).toEqual(['hire', 'no_hire']);
    const tech = card.consolidated!.competencies.find((c) => c.key === 'technical_depth')!;
    expect(tech.ratings.map((r) => r.rating).sort()).toEqual([2, 4]);
    expect(tech.disagreement).toBe(true);
    expect(card.consolidated!.leaning).toBe('split');
    expect(
      (
        await q<{ status: string }>(`select status from interviews where id = $1`, [ashaInterview])
      )[0]!.status,
    ).toBe('completed');
    expect(
      await q(
        `select 1 from notifications where event_key = 'recruitment.interview.all_submitted'`,
      ),
    ).not.toHaveLength(0);
  });

  it('keeps a submitted scorecard final: the service and the database refuse edits; an amendment is shown beside it', async () => {
    expect(
      await codeOf(
        as('interviewer', (s) =>
          saveScorecardDraft(s, { interviewId: ashaInterview, ratings: ratings(5) } as never),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        as('interviewer', (s) =>
          submitScorecard(s, {
            interviewId: ashaInterview,
            ratings: ratings(5),
            recommendation: 'strong_hire',
          } as never),
        ),
      ),
    ).toBeDefined();
    const { id } = (
      await q<{ id: string }>(
        `select id from interview_scorecards where interview_id = $1 and interviewer_user_id = $2`,
        [ashaInterview, uid('interviewer')],
      )
    )[0]!;
    await expect(
      q(`update interview_scorecards set recommendation = 'strong_hire' where id = $1`, [id]),
    ).rejects.toThrow(/cannot be changed/);
    await expect(
      q(`update interview_scorecards set ratings = '{}'::jsonb where id = $1`, [id]),
    ).rejects.toThrow(/cannot be changed/);
    // Only the author amends.
    expect(
      await codeOf(
        as('employee', (s) => amendScorecard(s, { scorecardId: id, note: 'Not mine to change' })),
      ),
    ).toBeDefined();
    await as('interviewer', (s) =>
      amendScorecard(s, {
        scorecardId: id,
        note: 'After the second round I would rate communication higher.',
      }),
    );
    const feedback = await as('hradmin', (s) => getFeedback(s, apps.asha!.id));
    const mine = feedback.interviews[0]!.cards.find((c) => c.interviewerId === uid('interviewer'))!;
    expect(mine.recommendation).toBe('hire');
    expect(mine.amendments.map((a) => a.note)).toEqual([
      'After the second round I would rate communication higher.',
    ]);
  });

  it('does not show scorecards of an interview to someone who is not on its panel and has no read permission', async () => {
    expect(await codeOf(as('payroll', (s) => getFeedback(s, apps.asha!.id)))).toBeDefined();
    expect(await codeOf(as(engManager, (s) => getFeedback(s, apps.asha!.id)))).toBeDefined();
    const qa = await as(qaManager, (s) => getFeedback(s, apps.asha!.id));
    expect(qa.viewer.canReadAll).toBe(true);
    expect(qa.interviews[0]!.cards).toHaveLength(2);
  });

  // ── the decision ───────────────────────────────────────────────────────────────────────────────

  it('needs a scorecard, the interview stage and (for a hire) the references the organisation asks for', async () => {
    expect(
      await codeOf(
        as('hradmin', (s) =>
          proposeDecision(s, {
            applicationId: apps.bina!.id,
            decision: 'hire',
            rationale: 'Strong across the board.',
          }),
        ),
      ),
    ).toBeDefined();
    await as('hradmin', (s) =>
      setReferencesRequired(s, { openingId: null, referencesRequired: 1 }),
    );
    expect(
      await codeOf(
        as('hradmin', (s) =>
          proposeDecision(s, {
            applicationId: apps.asha!.id,
            decision: 'hire',
            rationale: 'Strong across the board.',
          }),
        ),
      ),
    ).toBe('errors.interviews.decision.referencesMissing');
    const { id } = await as('hradmin', (s) =>
      addReference(s, {
        applicationId: apps.asha!.id,
        name: 'Ravi Demo-Referee',
        organisation: 'Sunrise Demo',
        relationship: 'Former manager',
        phone: '98765 43210',
        email: 'ravi@example.test',
      }),
    );
    // A referee who was not reached does not count.
    await as('hradmin', (s) => recordReferenceOutcome(s, { id, outcome: 'unreachable' }));
    expect(
      await codeOf(
        as('hradmin', (s) =>
          proposeDecision(s, {
            applicationId: apps.asha!.id,
            decision: 'hire',
            rationale: 'Strong across the board.',
          }),
        ),
      ),
    ).toBe('errors.interviews.decision.referencesMissing');
    await as('hradmin', (s) =>
      recordReferenceOutcome(s, { id, outcome: 'positive', notes: 'Reliable and careful.' }),
    );
    // No-hire is never held back by references; the reason is required.
    expect(
      await codeOf(
        as('hradmin', (s) =>
          proposeDecision(s, {
            applicationId: apps.asha!.id,
            decision: 'no_hire',
            rationale: 'Not the right fit now.',
          } as never),
        ),
      ),
    ).toBeDefined();
  });

  it('masks referee contact details without the contact permission', async () => {
    const hr = await as('hradmin', (s) => listReferences(s, apps.asha!.id));
    // HR holds the contact permission through the recruitment seed.
    expect(hr.items[0]!.contactMasked).toBe(false);
    expect(hr.items[0]!.phone).toBe('+919876543210');
    const reader = await as(checkReader, (s) => listReferences(s, apps.asha!.id));
    expect(reader.items[0]!.phone).toBe('+91 ••••• ••210');
    expect(reader.items[0]!.email).toBe('r•••@example.test');
    expect(reader.items[0]!.contactMasked).toBe(true);
    expect(reader.can.manage).toBe(false);
    expect(
      await codeOf(
        as(checkReader, (s) =>
          addReference(s, {
            applicationId: apps.asha!.id,
            name: 'Nope Nope',
            relationship: 'Friend',
            email: 'x@example.test',
          }),
        ),
      ),
    ).toBeDefined();
    // No audit entry carries the referee's details.
    const dump = JSON.stringify(
      await q(`select after, before from audit_log where action like 'recruitment.reference.%'`),
    );
    expect(dump).not.toContain('Ravi');
    expect(dump).not.toContain('example.test');
  });

  it('puts a hire decision through approval: the maker cannot approve it, another person can, and the card moves to the offer stage', async () => {
    const proposed = await as('hradmin', (s) =>
      proposeDecision(s, {
        applicationId: apps.asha!.id,
        decision: 'hire',
        rationale: 'Strong across the board; references are good.',
      }),
    );
    const [decision] = await q<{ status: string; evidence: { rounds: unknown[] } }>(
      `select status, evidence from hiring_decisions where id = $1`,
      [proposed.id],
    );
    expect(decision!.status).toBe('pending');
    expect(decision!.evidence.rounds).toHaveLength(1);
    expect(await stageKind('asha')).toBe('interview');
    // A second open decision is refused; the record's content cannot be changed.
    expect(
      await codeOf(
        as('hradmin', (s) =>
          proposeDecision(s, {
            applicationId: apps.asha!.id,
            decision: 'hire',
            rationale: 'Again, the same thing.',
          }),
        ),
      ),
    ).toBe('errors.interviews.decision.alreadyOpen');
    await expect(
      q(`update hiring_decisions set decision = 'no_hire' where id = $1`, [proposed.id]),
    ).rejects.toThrow(/cannot be changed/);
    // The maker cannot approve; nor can someone without the approver role.
    expect(await codeOf(as('hradmin', (s) => approveRequest(s, proposed.requestId)))).toBeDefined();
    expect(await codeOf(as('hrexec', (s) => approveRequest(s, proposed.requestId)))).toBeDefined();
    expect(await stageKind('asha')).toBe('interview');
    await as(approver, (s) => approveRequest(s, proposed.requestId));
    expect(await stageKind('asha')).toBe('offer');
    expect(
      (
        await q<{ status: string }>(`select status from applications where id = $1`, [
          apps.asha!.id,
        ])
      )[0]!.status,
    ).toBe('offer');
    const views = await as('hradmin', (s) => listDecisions(s, apps.asha!.id));
    expect(views[0]).toMatchObject({
      status: 'approved',
      decision: 'hire',
      decidedByName: 'Anil Demo-Approver',
    });
    expect(
      await q(`select 1 from audit_log where action = 'recruitment.decision.approved'`),
    ).not.toHaveLength(0);
    // Nothing in this package sets hired.
    expect((await q(`select 1 from applications where status = 'hired'`)).length).toBe(0);
  });

  it('rejects the application with the chosen reason when a no-hire decision is approved, and cancels its open interviews', async () => {
    // Bina: a scorecard from the panel first.
    const interviewId = (
      await q<{ id: string }>(`select id from interviews where application_id = $1`, [
        apps.bina!.id,
      ])
    )[0]!.id;
    await as('interviewer', (s) =>
      submitScorecard(s, {
        interviewId,
        ratings: ratings(1),
        recommendation: 'strong_no_hire',
      } as never),
    );
    const proposed = await as('hradmin', (s) =>
      proposeDecision(s, {
        applicationId: apps.bina!.id,
        decision: 'no_hire',
        rationale: 'Did not meet the bar on any competency.',
        rejectionReasonId: reasonId,
      }),
    );
    await as(approver, (s) => approveRequest(s, proposed.requestId));
    expect(await stageKind('bina')).toBe('rejected');
    const [row] = await q<{ rejection_reason_id: string }>(
      `select rejection_reason_id from application_pipeline where application_id = $1`,
      [apps.bina!.id],
    );
    expect(row!.rejection_reason_id).toBe(reasonId);
    // The second panel member's interview is still open: closing the application cancels it.
    expect(
      (
        await q<{ status: string }>(`select status from interviews where id = $1`, [interviewId])
      )[0]!.status,
    ).toBe('cancelled');
  });

  it('lets the proposer take a pending decision back, and a returned or withdrawn decision does not move the card', async () => {
    const interviewId = (
      await q<{ id: string }>(`select id from interviews where application_id = $1`, [
        apps.chetan!.id,
      ])
    )[0]!.id;
    await as('interviewer', (s) =>
      submitScorecard(s, { interviewId, ratings: ratings(3), recommendation: 'hire' } as never),
    );
    await as('employee', (s) =>
      submitScorecard(s, { interviewId, ratings: ratings(3), recommendation: 'hire' } as never),
    );
    const proposed = await as('hradmin', (s) =>
      proposeDecision(s, {
        applicationId: apps.chetan!.id,
        decision: 'hire',
        rationale: 'Meets the bar, references fine.',
      }).catch(() => null),
    );
    // References are required for a hire here: add a counting one first.
    expect(proposed).toBeNull();
    await as('hradmin', (s) =>
      setReferencesRequired(s, { openingId: null, referencesRequired: 0 }),
    );
    const again = await as('hradmin', (s) =>
      proposeDecision(s, {
        applicationId: apps.chetan!.id,
        decision: 'hire',
        rationale: 'Meets the bar, references fine.',
      }),
    );
    expect(await codeOf(as('hrexec', (s) => withdrawDecision(s, again.id)))).toBeDefined();
    await as('hradmin', (s) => withdrawDecision(s, again.id));
    expect(
      (
        await q<{ status: string }>(`select status from hiring_decisions where id = $1`, [again.id])
      )[0]!.status,
    ).toBe('withdrawn');
    expect(await stageKind('chetan')).toBe('interview');
  });

  it('keeps someone who still owes a scorecard from proposing a decision on it', async () => {
    const mgr = await createStaffWithRole(t, {
      name: 'Mina Demo-Manager',
      roleKey: 'hiring_manager',
      scope: { department: 'QA' },
    });
    const interviewId = (
      await q<{ id: string }>(`select id from interviews where application_id = $1`, [apps.dev!.id])
    )[0]!.id;
    await q(`update interviews set status = 'scheduled' where id = $1`, [interviewId]).catch(
      () => undefined,
    );
    // Dev's interview was cancelled earlier; put the manager on a fresh one.
    const fresh = await as('hradmin', (s) =>
      moveApplication(s, { applicationId: apps.dev!.id, toKind: 'screening' }),
    );
    expect(fresh.kind).toBe('screening');
    const made = await schedule('hradmin', 'dev', {
      date: day(9),
      time: '16:00',
      panel: [{ userId: mgr.id, isLead: true }],
    } as never);
    expect(made.done).toBe(true);
    expect(await stageKind('dev')).toBe('interview');
    expect(
      await codeOf(
        as(mgr, (s) =>
          proposeDecision(s, {
            applicationId: apps.dev!.id,
            decision: 'hire',
            rationale: 'I liked them a lot, honestly.',
          }),
        ),
      ),
    ).toBeDefined();
  });

  // ── screening ──────────────────────────────────────────────────────────────────────────────────

  it('asks the opening’s screening questions, stores the answers, and only flags a knock-out (never rejects)', async () => {
    await as('hradmin', (s) =>
      saveScreeningQuestions(s, {
        openingId,
        questions: [
          {
            text: 'Do you hold a valid driving licence?',
            kind: 'yes_no',
            required: true,
            knockout: { accept: ['yes'] },
          },
          {
            text: 'How often can you travel to sites?',
            kind: 'choice',
            options: ['Never', 'Sometimes', 'Often'],
            required: false,
            knockout: { accept: ['Sometimes', 'Often'] },
          },
          {
            text: 'Expected annual pay (in lakh)',
            kind: 'number',
            required: false,
            knockout: { max: 12 },
          },
          { text: 'Anything else?', kind: 'text', required: false },
        ],
      } as never),
    );
    const questions = await as('hradmin', (s) => listScreeningQuestions(s, openingId));
    expect(questions).toHaveLength(4);
    const keys = questions.map((x) => x.key);
    // Required ones must be answered, options must be offered ones.
    expect(
      await codeOf(as('hradmin', (s) => checkApplicantAnswers(s, openingId, {}))),
    ).toBeDefined();
    expect(
      await codeOf(
        as('hradmin', (s) =>
          checkApplicantAnswers(s, openingId, { [keys[0]!]: 'yes', [keys[1]!]: 'Daily' }),
        ),
      ),
    ).toBeDefined();

    await apply('knock', 'Kiran Demo-Applicant', {
      screeningAnswers: {
        [keys[0]!]: 'no',
        [keys[1]!]: 'Never',
        [keys[2]!]: 18,
        [keys[3]!]: 'Happy to relocate',
      },
    } as never);
    await apply('fine', 'Farah Demo-Applicant', {
      screeningAnswers: { [keys[0]!]: 'yes', [keys[1]!]: 'Often', [keys[2]!]: 9 },
    } as never);
    const [stored] = await q<{ extra_answers: { screening: Record<string, unknown> } }>(
      `select extra_answers from applications where id = $1`,
      [apps.knock!.id],
    );
    expect(stored!.extra_answers.screening[keys[3]!]).toBe('Happy to relocate');
    const board = await as('hradmin', (s) => getBoard(s, openingId));
    const knock = board.cards.find((c) => c.applicationId === apps.knock!.id)!;
    const fine = board.cards.find((c) => c.applicationId === apps.fine!.id)!;
    expect(knock.knockout).toEqual([
      'Do you hold a valid driving licence?',
      'How often can you travel to sites?',
      'Expected annual pay (in lakh)',
    ]);
    expect(fine.knockout).toEqual([]);
    // Filterable, and still in the first stage: nobody was rejected automatically.
    const flagged = await as('hradmin', (s) => getBoard(s, openingId, { knockout: true }));
    expect(flagged.cards.map((c) => c.applicationId)).toEqual([apps.knock!.id]);
    expect(await stageKind('knock')).toBe('new');
    const detail = await as('hradmin', (s) => getApplicationScreening(s, apps.knock!.id));
    expect(detail!.knockedOut).toBe(true);
    expect(detail!.answers[0]).toMatchObject({
      question: 'Do you hold a valid driving licence?',
      answer: 'no',
    });
    // Rules that cannot work are refused when saved.
    expect(
      await codeOf(
        as('hradmin', (s) =>
          saveScreeningQuestions(s, {
            openingId,
            questions: [{ text: 'Free text knock-out', kind: 'text', knockout: { accept: ['x'] } }],
          } as never),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(as('hrexec', (s) => saveScreeningQuestions(s, { openingId, questions: [] }))),
    ).toBeDefined();
    await as('hradmin', (s) => saveScreeningQuestions(s, { openingId, questions: [] }));
  });

  it('shows the knock-out rules only to who may edit them; an interview reader sees the questions alone', async () => {
    await as('hradmin', (s) =>
      saveScreeningQuestions(s, {
        openingId,
        questions: [
          {
            text: 'Do you hold a valid driving licence?',
            kind: 'yes_no',
            required: true,
            knockout: { accept: ['yes'] },
          },
          { text: 'Expected annual pay (in lakh)', kind: 'number', knockout: { max: 12 } },
        ],
      } as never),
    );
    try {
      const admin = await as('hradmin', (s) => listScreeningQuestions(s, openingId));
      expect(admin.map((x) => x.knockout)).toEqual([{ accept: ['yes'] }, { max: 12 }]);
      // A hiring manager reads interviews (and this opening) but does not edit the settings.
      const reader = await as(qaManager, (s) => listScreeningQuestions(s, openingId));
      expect(reader.map((x) => x.text)).toEqual(admin.map((x) => x.text));
      expect(reader.map((x) => x.knockout)).toEqual([null, null]);
    } finally {
      await as('hradmin', (s) => saveScreeningQuestions(s, { openingId, questions: [] }));
    }
  });

  it('sends an assessment link with a deadline through the message service', async () => {
    const result = await as('hradmin', (s) =>
      sendAssessment(s, {
        applicationId: apps.fine!.id,
        title: 'Plant inspection exercise',
        link: 'https://tests.example.test/abc',
        deadlineDate: day(5),
        deadlineTime: '18:00',
      }),
    );
    expect(result.candidateNotice).toBe('sent');
    const body = (
      await q<{ body: string }>(
        `select body from candidate_messages where application_id = $1 and purpose = 'assessment'`,
        [apps.fine!.id],
      )
    )[0]!.body;
    expect(body).toContain('https://tests.example.test/abc');
    expect(body).toMatch(/Please finish it by .*(IST|GMT\+5:30)/);
    expect(
      await codeOf(
        as('hradmin', (s) =>
          sendAssessment(s, {
            applicationId: apps.fine!.id,
            title: 'Late exercise',
            link: 'https://tests.example.test/x',
            deadlineDate: day(-2),
            deadlineTime: '18:00',
          }),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        as(engManager, (s) =>
          sendAssessment(s, {
            applicationId: apps.fine!.id,
            title: 'Nope exercise',
            link: 'https://tests.example.test/x',
            deadlineDate: day(2),
            deadlineTime: '18:00',
          }),
        ),
      ),
    ).toBeDefined();
  });

  // ── background checks ──────────────────────────────────────────────────────────────────────────

  it('refuses to start a background check until the candidate’s consent is recorded, then records it with core’s consent support', async () => {
    const before = await as('hradmin', (s) => listBackgroundChecks(s, apps.fine!.id));
    expect(before.consent.recorded).toBe(false);
    expect(
      await codeOf(
        as('hradmin', (s) =>
          startBackgroundCheck(s, {
            applicationId: apps.fine!.id,
            providerName: 'Demo Verify Ltd',
            checks: ['education', 'employment'],
          }),
        ),
      ),
    ).toBe('errors.interviews.check.consentRequired');
    expect((await q(`select 1 from background_checks`)).length).toBe(0);
    // Not for people without the manage permission, nor outside scope.
    expect(
      await codeOf(
        as(checkReader, (s) =>
          recordBackgroundConsent(s, { applicationId: apps.fine!.id, method: 'paper' }),
        ),
      ),
    ).toBeDefined();
    expect(
      await codeOf(
        as(engManager, (s) =>
          recordBackgroundConsent(s, { applicationId: apps.fine!.id, method: 'paper' }),
        ),
      ),
    ).toBeDefined();
    await as('hradmin', (s) =>
      recordBackgroundConsent(s, { applicationId: apps.fine!.id, method: 'paper' }),
    );
    expect(
      (await as('hradmin', (s) => listBackgroundChecks(s, apps.fine!.id))).consent.recorded,
    ).toBe(true);
    const started = await as('hradmin', (s) =>
      startBackgroundCheck(s, {
        applicationId: apps.fine!.id,
        providerName: 'Demo Verify Ltd',
        checks: ['education', 'employment', 'identity'],
      }),
    );
    const [row] = await q<{ consent_id: string; status: string }>(
      `select consent_id, status from background_checks where id = $1`,
      [started.id],
    );
    expect(row!.status).toBe('requested');
    expect(
      (await q(`select 1 from document_consents where id = $1`, [row!.consent_id])).length,
    ).toBe(1);
    // A candidate who withdrew consent cannot be checked.
    await q(
      `update candidates set consent_withdrawn_at = now() where id = (select candidate_id from application_pipeline where application_id = $1)`,
      [apps.fine!.id],
    );
    expect(
      await codeOf(
        as('hradmin', (s) =>
          startBackgroundCheck(s, {
            applicationId: apps.fine!.id,
            providerName: 'Demo Verify Ltd',
            checks: ['identity'],
          }),
        ),
      ),
    ).toBeDefined();
  });

  it('refuses a decision on a closed application and anything for a signed-out or unrelated staff member', async () => {
    expect(
      await codeOf(
        as('hradmin', (s) =>
          proposeDecision(s, {
            applicationId: apps.bina!.id,
            decision: 'hire',
            rationale: 'Trying to reopen it.',
          }),
        ),
      ),
    ).toBeDefined();
    expect(await codeOf(as('payroll', (s) => listInterviews(s)))).toBeDefined();
    expect(await codeOf(as('payroll', (s) => listDecisions(s, apps.asha!.id)))).toBeDefined();
  });

  it('says why the candidate was not told: the message service’s own refusal', async () => {
    // The candidate of `fine` withdrew consent in the background check test above.
    const result = await as('hradmin', (s) =>
      sendAssessment(s, {
        applicationId: apps.fine!.id,
        title: 'Second exercise',
        link: 'https://tests.example.test/def',
        deadlineDate: day(6),
        deadlineTime: '18:00',
      }),
    );
    expect(result.candidateNotice).toBe('refused');
    expect(result.candidateReason).toBe('errors.pipeline.message.consentWithdrawn');
  });

  it('sends the invitation with a calendar file, and withdraws it with the cancellation', async () => {
    await apply('esha', 'Esha Demo-Applicant');
    const made = await schedule('hradmin', 'esha', { date: day(12) });
    expect(made).toMatchObject({ done: true, candidateNotice: 'sent' });
    const id = (made as { id: string }).id;
    const files = () =>
      q<{ destination: string; calendar: string }>(
        `select d.destination, x.calendar from notification_delivery_extras x
           join notification_deliveries d on d.id = x.delivery_id
          where x.calendar like '%' || $1 || '%'`,
        [`${id}@interviews.solarhr`],
      );
    const invited = await files();
    const candidate = invited.find((f) => f.destination === 'esha@example.test')!;
    expect(candidate.calendar).toContain('METHOD:REQUEST');
    expect(candidate.calendar).toContain('SUMMARY:Interview for');
    // The panel is not listed to the candidate.
    expect(candidate.calendar).not.toContain(t.email('interviewer'));
    for (const who of ['interviewer', 'employee']) {
      const file = invited.find((f) => f.destination === t.email(who))!;
      expect(file.calendar, who).toContain('METHOD:REQUEST');
      expect(file.calendar, who).toContain('SUMMARY:Interview: Esha');
    }

    await as('hradmin', (s) => cancelInterview(s, { interviewId: id, reason: 'Panel away' }));
    const withdrawn = (await files()).filter((f) => f.calendar.includes('METHOD:CANCEL'));
    expect(withdrawn.map((f) => f.destination).sort()).toEqual(
      ['esha@example.test', t.email('employee'), t.email('interviewer')].sort(),
    );
  });

  it('sends whoever makes the change their own file, and withdraws the candidate’s on rejection', async () => {
    await apply('farid', 'Farid Demo-Applicant');
    const made = await schedule('hradmin', 'farid', {
      date: day(16),
      panel: [{ userId: uid('hradmin'), isLead: true }],
    });
    const id = (made as { id: string }).id;
    const files = () =>
      q<{ destination: string; calendar: string }>(
        `select d.destination, x.calendar from notification_delivery_extras x
           join notification_deliveries d on d.id = x.delivery_id
          where x.calendar like '%' || $1 || '%'`,
        [`${id}@interviews.solarhr`],
      );
    expect((await files()).map((f) => f.destination).sort()).toEqual(
      ['farid@example.test', t.email('hradmin')].sort(),
    );
    const invited = async () =>
      (await as('hradmin', (s) => listInterviews(s))).items.find((i) => i.id === id)!
        .candidateInvited;
    expect(await invited()).toBe(true);

    await as('hradmin', (s) =>
      moveApplication(s, { applicationId: apps.farid!.id, toKind: 'rejected', reasonId }),
    );
    const withdrawn = (await files()).filter((f) => f.calendar.includes('METHOD:CANCEL'));
    expect(withdrawn.map((f) => f.destination).sort()).toEqual(
      ['farid@example.test', t.email('hradmin')].sort(),
    );
    // The same entry, one version on.
    for (const file of withdrawn) expect(file.calendar).toContain('SEQUENCE:1');
    const stillHolds = async () =>
      (await as('hradmin', (s) => listInterviews(s))).items.find((i) => i.id === id)!
        .candidateStillHolds;
    expect(await stillHolds()).toBe(false);
    // The cancellation never gets there after all: the warning comes back.
    await q(
      `update notification_deliveries set status = 'failed', last_error = 'x'
        where id in (select delivery_id from notification_delivery_extras
                      where calendar like '%METHOD:CANCEL%' and calendar like '%' || $1 || '%')`,
      [`${id}@interviews.solarhr`],
    );
    expect(await stillHolds()).toBe(true);
  });

  it('records and flags a candidate who could not be told their entry is gone', async () => {
    await apply('gita', 'Gita Demo-Applicant');
    const made = await schedule('hradmin', 'gita', { date: day(18) });
    const id = (made as { id: string }).id;
    await q(
      `update candidates set consent_withdrawn_at = now()
        where id = (select candidate_id from interviews where id = $1)`,
      [id],
    );
    // How a candidate who withdraws is recorded: a member of staff moves the application.
    await as('hradmin', (s) =>
      moveApplication(s, { applicationId: apps.gita!.id, toKind: 'withdrawn', reasonId }),
    );
    const item = (await as('hradmin', (s) => listInterviews(s))).items.find((i) => i.id === id)!;
    expect(item).toMatchObject({ candidateInvited: true, candidateStillHolds: true });
    const [event] = await q<{ detail: { notice: string; code: string } }>(
      `select detail from interview_events where interview_id = $1 and kind = 'candidate_not_told'`,
      [id],
    );
    expect(event!.detail).toEqual({
      notice: 'refused',
      code: 'errors.pipeline.message.consentWithdrawn',
    });
    // Nor is the invitation that did go to them sent again from the delivery screen.
    const [invitation] = await q<{ id: string }>(
      `update notification_deliveries set status = 'failed', last_error = 'x'
        where destination = 'gita@example.test' returning id`,
    );
    await expect(as('hradmin', (s) => resendDelivery(s, invitation!.id))).rejects.toMatchObject({
      code: 'errors.pipeline.message.consentWithdrawn',
    });
  });

  it('tells HR when a real site has no e-mail to reach the candidate with', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const made = await schedule('hradmin', 'esha', { date: day(14) });
      expect(made).toMatchObject({
        done: true,
        candidateNotice: 'refused',
        candidateReason: 'errors.pipeline.message.channelNotSetUp',
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
