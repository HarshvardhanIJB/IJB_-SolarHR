import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, inArray, sql } from '@solarhr/db/orm';
import {
  auditLog,
  documentUploadIntents,
  grades,
  learningAssignments,
  learningAttempts,
  learningPersonCertifications,
  learningPersonSkills,
  people,
  notifications,
} from '@solarhr/db';
import { withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { completeUpload, requestUpload } from '@solarhr/core/documents';
import { createTestObjectStore, type TestObjectStore } from '@solarhr/core/testing/storage';
import {
  addEmployeeLogin,
  createTeamFixture,
  grantRole,
  seedLearningForTest,
  type TeamFixture,
} from './testing';
import {
  addRequirement,
  assignTraining,
  assignmentsOfPerson,
  cancelAssignment,
  cancelSession,
  certificateDownload,
  completeCertificateUpload,
  completeVideoUpload,
  correctCertification,
  courseView,
  creditAttendance,
  decideRecord,
  endRule,
  expiryList,
  getSession,
  giveFeedback,
  grantAttempt,
  learningWork,
  listCertificationTypes,
  listRules,
  listSkills,
  listTrainings,
  lockAssignments,
  markAttendance,
  markItemDone,
  myAssessment,
  myLearning,
  nominate,
  personScores,
  proposeCertification,
  proposeSkill,
  requestCertificateUpload,
  requestVideoUpload,
  runAssignmentSync,
  runLearningReminders,
  runPassCertificates,
  saveAssessment,
  saveCourseItem,
  saveQuestion,
  saveRule,
  saveSession,
  saveTraining,
  setLearningClockOverride,
  skillMatrix,
  startAttempt,
  storeCertificateFile,
  submitAttempt,
  tracking,
  trackingWorkbook,
} from './index';

/*
 * One invented team, told through: a rule by grade, a joiner and a repeat with the clock moved, a
 * session that completes an assignment, certificates proposed, confirmed and reminded, and an
 * assessment marked on the server. Every date is fixed and the clock pinned.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:30') => new Date(`${date}T${hhmm}:00+05:30`);
let clock = at('2026-09-01');
const pin = (date: string, hhmm?: string) => {
  clock = at(date, hhmm);
};
const PDF = new TextEncoder().encode('%PDF-1.4\n% invented certificate\n');

describe.skipIf(!gate.available)('learning (database)', () => {
  let t: SeededTestDatabase;
  let storage: TestObjectStore;
  let team: TeamFixture;
  let hr: Actor;
  let hrExec: Actor;
  let lead: Actor;
  let asha: Actor;
  let bala: Actor;
  let dev: Actor;
  let height = '';
  let posh = '';
  let induction = '';
  let electrical = '';
  let ruleId = '';
  let heightSession = '';
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const refusal = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      return (error as { code?: string }).code ?? (error as Error).message;
    }
  };
  const teamIds = () => Object.values(team.persons);
  const rowsOf = (training: string) =>
    db()
      .select()
      .from(learningAssignments)
      .where(
        and(
          eq(learningAssignments.trainingId, training),
          inArray(learningAssignments.personId, teamIds()),
        ),
      );
  const rowOf = async (key: keyof TeamFixture['persons'], training: string) =>
    (await rowsOf(training))
      .filter((r) => r.personId === team.persons[key])
      .sort((a, b) => b.cycle - a.cycle)[0]!;
  const noticesOf = async (actor: Actor, eventKey: string) =>
    (
      await db()
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, actor.userId!), eq(notifications.eventKey, eventKey)))
    ).length;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    storage = await createTestObjectStore();
    await seedLearningForTest(t);
    setLearningClockOverride(() => clock);
    team = await createTeamFixture(db(), t.orgId, { prefix: 'LRN', joinerStart: '2026-10-12' });
    const login = (key: keyof TeamFixture['persons'], roleKey: string) =>
      addEmployeeLogin(t, { name: team.names[key], personId: team.persons[key], roleKey });
    lead = await login('lead', 'hiring_manager');
    asha = await login('asha', 'employee');
    bala = await login('bala', 'employee');
    dev = await login('dev', 'employee');
    hr = await t.actor('hradmin');
    await grantRole(t, 'hrexec', 'hr_executive');
    hrExec = await t.actor('hrexec');
    const trainings = await as(hr, listTrainings);
    const named = (name: string) => trainings.find((x) => x.name.startsWith(name))!.id;
    height = named('Working at height');
    posh = named('Prevention of sexual harassment');
    induction = named('Site safety induction');
    electrical = named('Electrical safety');
  }, 300_000);

  afterAll(async () => {
    setLearningClockOverride(null);
    await storage?.cleanup();
    await t?.drop();
  });

  describe('mandatory training by grade', () => {
    it('is assigned to everyone of the grade, once however often the job runs', async () => {
      pin('2026-09-01');
      const [l7] = await db()
        .select({ id: grades.id })
        .from(grades)
        .where(and(eq(grades.orgId, t.orgId), eq(grades.code, 'L7')));
      const input = {
        name: 'Height refresher for technicians',
        trainingId: height,
        gradeIds: [l7!.id],
        departmentIds: [],
        positionIds: [],
        locationIds: [],
        legalEntityIds: [team.entityId],
        joinersOnly: false,
        dueDays: 30,
        joinerDueDays: 7,
        repeatMonths: 12,
        effectiveFrom: '2026-09-01',
      };
      expect(await refusal(as(asha, (s) => saveRule(s, input)))).toBe('errors.core.accessDenied');
      ruleId = (await as(hr, (s) => saveRule(s, input))).id;
      // Two workers at the same moment: one waits for the other, and each row is made once.
      const both = await Promise.all([
        runAssignmentSync(db(), { now: clock }),
        runAssignmentSync(db(), { now: clock }),
      ]);
      expect(both.map((r) => r.created).sort()).toEqual([0, 3]);
      expect(await runAssignmentSync(db(), { now: clock })).toEqual({
        created: 0,
        cancelled: 0,
      });
      const rows = await rowsOf(height);
      expect(rows.map((r) => r.personId).sort()).toEqual(
        [team.persons.asha, team.persons.bala, team.persons.dev].sort(),
      );
      expect(new Set(rows.map((r) => r.dueOn))).toEqual(new Set(['2026-10-01']));
      expect(await noticesOf(asha, 'learning.notice.assigned')).toBe(1);
      // Somebody with no seat yet is not given training by hand either: the job would close it.
      expect(
        await refusal(
          as(hr, (s) =>
            assignTraining(s, {
              personIds: [team.persons.chetan],
              trainingId: induction,
              dueOn: '2026-12-01',
            }),
          ),
        ),
      ).toBe('errors.learning.noSeat');
    });

    it('reaches a joiner on the day they join, due a week later', async () => {
      pin('2026-10-12');
      expect((await runAssignmentSync(db(), { now: clock })).created).toBe(1);
      const row = await rowOf('chetan', height);
      expect(row.dueOn).toBe('2026-10-19');
    });

    it('is tracked for the manager’s team and for the company, with an Excel export', async () => {
      pin('2026-10-13');
      const mine = await as(lead, (s) => tracking(s, { view: 'team' }));
      const states = new Map(mine.rows.map((r) => [r.personId, r.state]));
      expect(states.get(team.persons.asha)).toBe('overdue');
      expect(states.get(team.persons.chetan)).toBe('due');
      // Not in the lead's reporting line (the seat above is under the head).
      expect(states.has(team.persons.dev)).toBe(false);
      const company = await as(hr, (s) => tracking(s, { view: 'company' }));
      expect(company.rows.map((r) => r.personId)).toContain(team.persons.dev);
      // The switch to "my team" is offered only to someone who has one.
      expect(mine.hasTeam).toBe(true);
      expect((await as(hrExec, (s) => tracking(s, { view: 'company' }))).hasTeam).toBe(false);
      expect(await refusal(as(asha, (s) => tracking(s, { view: 'team' })))).toBe(
        'errors.core.accessDenied',
      );
      const file = await as(lead, (s) => trackingWorkbook(s, { view: 'team' }));
      expect(file.rows).toBe(mine.rows.length);
      expect(file.fileName).toBe('training-team-2026-10-13.xlsx');
      const work = await as(lead, learningWork);
      expect(work.teamOverdue?.count).toBe(2);
    });

    it('is completed by attending a session the trainer marks, within the seats', async () => {
      pin('2026-10-13');
      const session = await as(hr, (s) =>
        saveSession(s, {
          trainingId: height,
          mode: 'classroom',
          startsLocal: '2026-10-13T15:00',
          endsLocal: '2026-10-13T17:00',
          trainerPersonId: team.persons.lead,
          trainerName: '',
          place: 'Training room, Pune yard',
          link: '',
          seats: 2,
        }),
      );
      heightSession = session.id;
      await as(asha, (s) => nominate(s, { sessionId: session.id, personIds: [team.persons.asha] }));
      // A colleague cannot book another; a manager books their own people.
      expect(
        await refusal(
          as(asha, (s) => nominate(s, { sessionId: session.id, personIds: [team.persons.bala] })),
        ),
      ).toBe('errors.core.notFound');
      await as(lead, (s) => nominate(s, { sessionId: session.id, personIds: [team.persons.bala] }));
      expect(
        await refusal(
          as(hr, (s) => nominate(s, { sessionId: session.id, personIds: [team.persons.chetan] })),
        ),
      ).toBe('errors.learning.sessionFull');

      const marks = [
        { personId: team.persons.asha, attendance: 'attended' as const },
        { personId: team.persons.bala, attendance: 'absent' as const },
      ];
      expect(
        await refusal(as(asha, (s) => markAttendance(s, { sessionId: session.id, marks }))),
      ).toBe('errors.core.accessDenied');
      // The colleague booked sees only their own seat.
      const own = await as(asha, (s) => getSession(s, session.id));
      expect(own.roster.map((r) => r.personId)).toEqual([team.persons.asha]);
      expect(own.canMark).toBe(false);

      await as(lead, (s) => markAttendance(s, { sessionId: session.id, marks }));
      expect(await rowOf('asha', height)).toMatchObject({
        completedOn: '2026-10-13',
        completionKind: 'session',
      });
      expect((await rowOf('bala', height)).completedOn).toBeNull();

      // Correcting the mark takes the completion back, and marking again gives it.
      await as(lead, (s) =>
        markAttendance(s, {
          sessionId: session.id,
          marks: [{ personId: team.persons.asha, attendance: 'absent' }],
        }),
      );
      expect((await rowOf('asha', height)).completedOn).toBeNull();
      await as(lead, (s) =>
        markAttendance(s, {
          sessionId: session.id,
          marks: [{ personId: team.persons.asha, attendance: 'attended' }],
        }),
      );
      expect((await rowOf('asha', height)).completedOn).toBe('2026-10-13');

      await as(asha, (s) =>
        giveFeedback(s, { sessionId: session.id, rating: 4, comment: 'Clear' }),
      );
      expect(
        await refusal(
          as(bala, (s) => giveFeedback(s, { sessionId: session.id, rating: 4, comment: '' })),
        ),
      ).toBe('errors.learning.notAttended');
    });

    it('comes round again twelve months after it was done, once', async () => {
      pin('2027-09-12');
      expect((await runAssignmentSync(db(), { now: clock })).created).toBe(0);
      pin('2027-09-13');
      const both = await Promise.all([
        runAssignmentSync(db(), { now: clock }),
        runAssignmentSync(db(), { now: clock }),
      ]);
      expect(both.map((r) => r.created).sort()).toEqual([0, 1]);
      expect(await rowOf('asha', height)).toMatchObject({ cycle: 2, dueOn: '2027-10-13' });
      expect((await runAssignmentSync(db(), { now: clock })).created).toBe(0);
    });

    it('ends with its rule: what is open is cancelled, what was done stays', async () => {
      pin('2027-09-14');
      await as(hr, (s) => endRule(s, ruleId));
      const ended = await runAssignmentSync(db(), { now: clock });
      expect(ended.cancelled).toBe(4);
      const first = (await rowsOf(height)).find(
        (r) => r.personId === team.persons.asha && r.cycle === 1,
      )!;
      expect(first).toMatchObject({ completedOn: '2026-10-13', cancelledOn: null });
    });

    it('never leaves two rounds open when an old attendance is corrected', async () => {
      pin('2027-09-20');
      await as(hr, (s) =>
        assignTraining(s, {
          personIds: [team.persons.asha],
          trainingId: height,
          dueOn: '2027-10-31',
        }),
      );
      await as(lead, (s) =>
        markAttendance(s, {
          sessionId: heightSession,
          marks: [{ personId: team.persons.asha, attendance: 'absent' }],
        }),
      );
      const open = (await rowsOf(height)).filter(
        (r) => r.personId === team.persons.asha && !r.completedOn && !r.cancelledOn,
      );
      // What was owed stays owed: the open round takes the old due date. It is the third: the one
      // closed with the rule stayed closed, and giving it again by hand made a new one.
      expect(open.map((r) => [r.cycle, r.dueOn])).toEqual([[3, '2026-10-01']]);
    });

    it('counts a session only for the round it fell in, and keeps a session that was held', async () => {
      pin('2027-09-22');
      const session = await as(hr, (s) =>
        saveSession(s, {
          trainingId: induction,
          mode: 'classroom',
          startsLocal: '2027-09-23T10:00',
          endsLocal: '2027-09-23T12:00',
          trainerPersonId: team.persons.lead,
          trainerName: '',
          place: 'Induction room',
          link: '',
          seats: 5,
        }),
      );
      await as(hr, (s) =>
        nominate(s, { sessionId: session.id, personIds: [team.persons.dev, team.persons.chetan] }),
      );
      // Assigned only after the day of the session.
      pin('2027-09-25');
      await as(hr, (s) =>
        assignTraining(s, {
          personIds: [team.persons.dev],
          trainingId: induction,
          dueOn: '2027-10-31',
        }),
      );
      await as(hr, (s) =>
        markAttendance(s, {
          sessionId: session.id,
          marks: [{ personId: team.persons.dev, attendance: 'attended' }],
        }),
      );
      expect((await rowOf('dev', induction)).completedOn).toBeNull();
      expect(await refusal(as(hr, (s) => cancelSession(s, session.id)))).toBe(
        'errors.learning.attendanceMarked',
      );
      expect((await as(hr, (s) => getSession(s, session.id))).canCancel).toBe(false);
    });

    it('gives one seat to one of two bookings made at the same moment', async () => {
      pin('2027-09-25');
      const session = await as(hr, (s) =>
        saveSession(s, {
          trainingId: induction,
          mode: 'classroom',
          startsLocal: '2027-10-20T10:00',
          endsLocal: '2027-10-20T12:00',
          trainerPersonId: null,
          trainerName: 'Outside trainer',
          place: 'Small room',
          link: '',
          seats: 1,
        }),
      );
      const both = await Promise.allSettled([
        as(asha, (s) => nominate(s, { sessionId: session.id, personIds: [team.persons.asha] })),
        as(lead, (s) => nominate(s, { sessionId: session.id, personIds: [team.persons.bala] })),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect((await as(hr, (s) => getSession(s, session.id))).session.taken).toBe(1);
    });
  });

  describe('certificates and skills', () => {
    let certification = '';
    let heightType = '';

    const attach = async (actor: Actor, certificationId: string) => {
      const deps = { store: storage.store };
      const ticket = await as(actor, (s) =>
        requestCertificateUpload(
          s,
          certificationId,
          { fileName: 'certificate.pdf', mediaType: 'application/pdf', sizeBytes: PDF.length },
          deps,
        ),
      );
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, PDF, { contentType: 'application/pdf' });
      await as(actor, (s) => completeCertificateUpload(s, certificationId, ticket.intentId, deps));
    };

    it('are proposed by the person and confirmed by somebody else, with the file', async () => {
      pin('2026-11-01');
      const types = await as(asha, listCertificationTypes);
      heightType = types.find((x) => x.name === 'Working at height')!.id;
      const input = {
        personId: team.persons.asha,
        certificationTypeId: heightType,
        issuer: 'Demo Safety Institute',
        certificateNumber: 'DEMO-WAH-001',
        issuedOn: '2024-02-01',
        expiresOn: '2027-01-31',
      };
      expect(await refusal(as(bala, (s) => proposeCertification(s, input)))).toBe(
        'errors.core.notFound',
      );
      certification = (await as(asha, (s) => proposeCertification(s, input))).id;
      expect(await refusal(as(asha, (s) => proposeCertification(s, input)))).toBe(
        'errors.learning.alreadyWaiting',
      );
      const confirm = {
        kind: 'certification' as const,
        id: certification,
        confirm: true,
        note: '',
      };
      expect(await refusal(as(asha, (s) => decideRecord(s, confirm)))).toBe(
        'errors.core.accessDenied',
      );
      expect(await refusal(as(lead, (s) => decideRecord(s, confirm)))).toBe(
        'errors.learning.documentRequired',
      );
      const deps = { store: storage.store };
      const ticket = await as(asha, (s) =>
        requestCertificateUpload(
          s,
          certification,
          { fileName: 'height.pdf', mediaType: 'application/pdf', sizeBytes: PDF.length },
          deps,
        ),
      );
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, PDF, { contentType: 'application/pdf' });
      await as(asha, (s) => completeCertificateUpload(s, certification, ticket.intentId, deps));
      expect(
        await refusal(as(lead, (s) => decideRecord(s, { ...confirm, documentId: null }))),
      ).toBe('errors.learning.fileChanged');
      await as(lead, (s) => decideRecord(s, confirm));
      const mine = await as(asha, myLearning);
      expect(mine.certifications[0]).toMatchObject({
        status: 'confirmed',
        state: 'valid',
        hasDocument: true,
      });
    });

    it('count at once when HR or the manager records them for someone else', async () => {
      const [skill] = await as(hr, listSkills);
      const made = await as(hr, (s) =>
        proposeSkill(s, { personId: team.persons.bala, skillId: skill!.id, level: 2, note: '' }),
      );
      const [row] = await db()
        .select()
        .from(learningPersonSkills)
        .where(eq(learningPersonSkills.id, made.id));
      expect(row).toMatchObject({ status: 'confirmed', decidedBy: hr.userId });
      const [entry] = await db()
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.entityId, made.id), eq(auditLog.action, 'confirm')));
      expect(entry!.metadata).toMatchObject({ recordedForAnother: true });

      // The manager records a certificate: it waits only for its file, which they may add.
      const types = await as(lead, listCertificationTypes);
      const recorded = await as(lead, (s) =>
        proposeCertification(s, {
          personId: team.persons.bala,
          certificationTypeId: types.find((x) => x.name === 'First aid at work')!.id,
          issuer: 'Demo Safety Institute',
          certificateNumber: 'DEMO-FA-002',
          issuedOn: '2026-02-01',
          expiresOn: '2030-01-31',
        }),
      );
      const statusOf = async () =>
        (
          await db()
            .select()
            .from(learningPersonCertifications)
            .where(eq(learningPersonCertifications.id, recorded.id))
        )[0]!;
      expect((await statusOf()).status).toBe('proposed');
      await attach(lead, recorded.id);
      expect(await statusOf()).toMatchObject({ status: 'confirmed', decidedBy: lead.userId });
    });

    it('are never confirmed by the person they are about, HR included', async () => {
      const [own] = await db()
        .select({ id: people.id })
        .from(people)
        .where(and(eq(people.orgId, t.orgId), eq(people.userId, hr.userId!)));
      const [skill] = await as(hr, listSkills);
      const made = await as(hr, (s) =>
        proposeSkill(s, { personId: own!.id, skillId: skill!.id, level: 3, note: '' }),
      );
      const confirm = { kind: 'skill' as const, id: made.id, confirm: true, note: '' };
      expect(await refusal(as(hr, (s) => decideRecord(s, confirm)))).toBe(
        'errors.learning.ownRecord',
      );
      // The database holds the same line.
      await expect(
        as(hr, (s) =>
          s.tx
            .update(learningPersonSkills)
            .set({ status: 'confirmed', decidedBy: hr.userId })
            .where(eq(learningPersonSkills.id, made.id)),
        ),
      ).rejects.toThrow();
      await as(hrExec, (s) => decideRecord(s, confirm));
    });

    it('keep the file that was confirmed, and a decided record cannot be rewritten', async () => {
      const [record] = await db()
        .select()
        .from(learningPersonCertifications)
        .where(eq(learningPersonCertifications.id, certification));
      // The person adds another version through the documents screens.
      const deps = { store: storage.store };
      const ticket = await as(asha, (s) =>
        requestUpload(
          s,
          {
            typeKey: 'learning_certificate',
            documentId: record!.documentId!,
            ownerEntityType: 'learning.certification',
            ownerEntityId: certification,
            title: 'Swapped',
            fileName: 'other.pdf',
            mediaType: 'application/pdf',
            sizeBytes: PDF.length,
          },
          deps,
        ),
      );
      const [intent] = await db()
        .select()
        .from(documentUploadIntents)
        .where(eq(documentUploadIntents.id, ticket.intentId));
      await storage.store.put(intent!.storageKey, PDF, { contentType: 'application/pdf' });
      await as(asha, (s) => completeUpload(s, ticket.intentId, deps));
      const file = await as(lead, (s) => certificateDownload(s, certification, deps));
      expect(file.version.versionNo).toBe(1);

      await expect(
        as(hr, (s) =>
          s.tx
            .update(learningPersonCertifications)
            .set({ expiresOn: '2030-01-01' })
            .where(eq(learningPersonCertifications.id, certification)),
        ),
      ).rejects.toThrow();
      await expect(
        as(hr, (s) =>
          s.tx.execute(
            sql`delete from learning_person_certifications where id = ${certification}::uuid`,
          ),
        ),
      ).rejects.toThrow();
    });

    it('stay current when an older certificate is recorded afterwards', async () => {
      const older = await as(hr, (s) =>
        proposeCertification(s, {
          personId: team.persons.asha,
          certificationTypeId: heightType,
          issuer: 'Demo Safety Institute',
          certificateNumber: 'DEMO-WAH-OLD',
          issuedOn: '2021-02-01',
          expiresOn: '2024-01-31',
        }),
      );
      await attach(hr, older.id);
      const rows = await db()
        .select()
        .from(learningPersonCertifications)
        .where(
          and(
            eq(learningPersonCertifications.personId, team.persons.asha),
            eq(learningPersonCertifications.certificationTypeId, heightType),
          ),
        );
      const statusOf = (id: string) => rows.find((r) => r.id === id)!.status;
      expect(statusOf(certification)).toBe('confirmed');
      expect(statusOf(older.id)).toBe('superseded');
    });

    it('remind the person and the manager once at each day count', async () => {
      const run = async (date: string) => {
        pin(date);
        return (await runLearningReminders(db(), { now: clock })).certificates;
      };
      expect(await run('2026-12-01')).toBe(0);
      expect(await run('2026-12-02')).toBe(1); // 60 days before
      expect(await run('2026-12-02')).toBe(0);
      expect(await run('2026-12-03')).toBe(0);
      expect(await run('2027-01-01')).toBe(1); // 30 days
      expect(await run('2027-01-24')).toBe(1); // 7 days
      expect(await run('2027-01-31')).toBe(0); // valid through its last day
      expect(await run('2027-02-01')).toBe(1); // expired
      expect(await run('2027-02-02')).toBe(0);
      expect(await noticesOf(asha, 'learning.notice.certificate_expiring')).toBe(3);
      expect(await noticesOf(asha, 'learning.notice.certificate_expired')).toBe(1);
      expect(await noticesOf(lead, 'learning.notice.team_certificate_expiring')).toBe(3);
      expect(await noticesOf(lead, 'learning.notice.team_certificate_expired')).toBe(1);
    });

    it('are listed as expired or missing for a seat that asks for them', async () => {
      pin('2027-02-02');
      await as(hr, (s) =>
        addRequirement(s, {
          positionId: team.seats.bala,
          certificationTypeId: heightType,
          skillId: null,
          minLevel: null,
          effectiveFrom: '2027-01-01',
        }),
      );
      const list = await as(lead, expiryList);
      const row = (key: keyof TeamFixture['persons']) =>
        list.rows.find((r) => r.personId === team.persons[key]);
      expect(row('asha')).toMatchObject({ state: 'expired', required: false, inTeam: true });
      expect(row('bala')).toMatchObject({ state: 'missing', required: true });
      expect(row('dev')).toBeUndefined();
      expect(await refusal(as(asha, expiryList))).toBe('errors.core.accessDenied');

      const matrix = await as(lead, (s) => skillMatrix(s, {}));
      const balaRow = matrix.rows.find((r) => r.personId === team.persons.bala)!;
      const column = matrix.columns.findIndex((c) => c.id === heightType);
      expect(balaRow.cells[column]).toMatchObject({ level: null, required: 1, gap: true });
    });
  });

  describe('assessments', () => {
    let attempt = '';

    it('send the questions without any answer to the person taking them', async () => {
      pin('2027-03-01');
      await as(hr, (s) =>
        saveAssessment(s, { trainingId: posh, passPercent: 60, attemptsAllowed: 2, active: true }),
      );
      await as(hr, (s) =>
        saveQuestion(s, {
          trainingId: posh,
          text: 'Who can raise a concern?',
          options: ['Anyone at work', 'Only managers'],
          correct: [0],
          sortOrder: 0,
          active: true,
        }),
      );
      await as(hr, (s) =>
        saveQuestion(s, {
          trainingId: posh,
          text: 'Which are not acceptable?',
          options: ['Unwelcome remarks', 'A project review', 'Unwanted touching'],
          correct: [0, 2],
          sortOrder: 1,
          active: true,
        }),
      );
      await as(lead, (s) =>
        assignTraining(s, {
          personIds: [team.persons.asha],
          trainingId: posh,
          dueOn: '2027-03-31',
        }),
      );
      const started = await as(asha, (s) => startAttempt(s, posh));
      attempt = started.attemptId;
      for (const question of started.questions) {
        expect(Object.keys(question).sort()).toEqual(['id', 'multiple', 'options', 'text']);
        for (const option of question.options) {
          expect(Object.keys(option).sort()).toEqual(['id', 'text']);
        }
      }
      const payload = JSON.stringify(await as(asha, (s) => myAssessment(s, posh)));
      expect(payload).not.toContain('correct');
      expect(
        await refusal(as(bala, (s) => submitAttempt(s, { attemptId: attempt, answers: {} }))),
      ).toBe('errors.core.notFound');
    });

    it('are marked on the server, within the attempts allowed, and complete the training', async () => {
      const open = (await as(asha, (s) => myAssessment(s, posh)))!.open!;
      const [first, second] = open.questions;
      const choice = (question: typeof first, index: number) => question!.options[index]!.id;
      const wrong = await as(asha, (s) =>
        submitAttempt(s, {
          attemptId: open.attemptId,
          answers: { [first!.id]: [choice(first, 1)] },
        }),
      );
      expect(wrong).toEqual({ scorePercent: 0, passed: false, attemptsLeft: 1 });
      // Two taps on "start" open one attempt; two on "send" mark it once.
      const [again, twin] = await Promise.all([
        as(asha, (s) => startAttempt(s, posh)),
        as(asha, (s) => startAttempt(s, posh)),
      ]);
      expect(twin.attemptId).toBe(again.attemptId);
      const send = () =>
        as(asha, (s) =>
          submitAttempt(s, {
            attemptId: again.attemptId,
            answers: {
              [first!.id]: [choice(first, 0)],
              [second!.id]: [choice(second, 2), choice(second, 0)],
            },
          }),
        );
      const sent = await Promise.allSettled([send(), send()]);
      expect(sent.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
      const right = sent.find((r) => r.status === 'fulfilled')!;
      expect(right.status === 'fulfilled' && right.value).toMatchObject({
        scorePercent: 100,
        passed: true,
      });
      attempt = again.attemptId;
      expect(await rowOf('asha', posh)).toMatchObject({ completionKind: 'assessment' });
      expect(await refusal(as(asha, (s) => startAttempt(s, posh)))).toBe(
        'errors.learning.alreadyPassed',
      );
      // A submitted attempt is what was marked.
      await expect(
        as(hr, (s) =>
          s.tx
            .update(learningAttempts)
            .set({ scorePercent: 100 })
            .where(eq(learningAttempts.id, open.attemptId)),
        ),
      ).rejects.toThrow();

      // Without an assignment there is nothing for an attempt to count towards.
      expect(await refusal(as(bala, (s) => startAttempt(s, posh)))).toBe(
        'errors.learning.notAssigned',
      );
      await as(lead, (s) =>
        assignTraining(s, {
          personIds: [team.persons.bala],
          trainingId: posh,
          dueOn: '2027-03-31',
        }),
      );
      for (let i = 0; i < 2; i++) {
        const tried = await as(bala, (s) => startAttempt(s, posh));
        await as(bala, (s) => submitAttempt(s, { attemptId: tried.attemptId, answers: {} }));
      }
      expect(await refusal(as(bala, (s) => startAttempt(s, posh)))).toBe(
        'errors.learning.noAttemptsLeft',
      );
    });

    it('allow one more try for one person, and only on the round in hand', async () => {
      const round = await rowOf('bala', posh);
      expect(await refusal(as(lead, (s) => grantAttempt(s, round.id)))).toBe(
        'errors.core.accessDenied',
      );
      await as(hr, (s) => grantAttempt(s, round.id));
      expect(await refusal(as(hr, (s) => grantAttempt(s, round.id)))).toBe(
        'errors.learning.noAttemptToGrant',
      );
      const granted = await as(bala, (s) => startAttempt(s, posh));
      // Taken back before it was sent: the attempt goes with it.
      await as(hr, (s) => cancelAssignment(s, round.id));
      const late = () =>
        as(bala, (s) => submitAttempt(s, { attemptId: granted.attemptId, answers: {} }));
      expect(await refusal(late())).toBe('errors.learning.attemptClosed');
      await as(lead, (s) =>
        assignTraining(s, {
          personIds: [team.persons.bala],
          trainingId: posh,
          dueOn: '2027-04-30',
        }),
      );
      expect(await refusal(late())).toBe('errors.learning.attemptClosed');
      // The closed attempt did not use up the granted try.
      const fresh = await as(bala, (s) => startAttempt(s, posh));
      expect(fresh.attemptId).not.toBe(granted.attemptId);
      await as(bala, (s) => submitAttempt(s, { attemptId: fresh.attemptId, answers: {} }));
    });

    it('show scores to the person, their manager and the training administrator only', async () => {
      const of = (actor: Actor) => as(actor, (s) => personScores(s, team.persons.asha));
      expect((await of(asha)).map((r) => r.scorePercent).sort()).toEqual([0, 100]);
      expect(await of(lead)).toHaveLength(2);
      expect(await of(hr)).toHaveLength(2);
      expect(await of(hrExec)).toEqual([]);
      expect(await of(bala)).toEqual([]);
      expect(await of(dev)).toEqual([]);
      const audit = await db()
        .select()
        .from(auditLog)
        .where(eq(auditLog.entityType, 'learning.attempt'));
      expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain('score');
    });

    it('issue a certificate once, drawn by the worker', async () => {
      const renderer = { fontCss: '', render: async () => Buffer.from(PDF) };
      const deps = { renderer, store: storage.store, now: () => clock };
      expect(await runPassCertificates(db(), deps)).toEqual({ drawn: 1, waiting: 0, failed: 0 });
      expect(await runPassCertificates(db(), deps)).toEqual({ drawn: 0, waiting: 0, failed: 0 });
      const [row] = await db()
        .select()
        .from(learningAttempts)
        .where(eq(learningAttempts.id, attempt));
      expect(row!.certificateDocumentId).not.toBeNull();
    });
  });

  describe('the home card', () => {
    /** Counts the statements sent to the database while `work` runs. */
    const queries = async (work: () => Promise<unknown>) => {
      const original = pg.Client.prototype.query;
      let count = 0;
      pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
        count += 1;
        return (original as (...a: unknown[]) => unknown).apply(this, args);
      } as typeof original;
      try {
        await work();
      } finally {
        pg.Client.prototype.query = original;
      }
      return count;
    };

    it('asks the same number of queries however many rows there are', async () => {
      pin('2027-02-15');
      const before = await queries(() => as(lead, learningWork));
      expect(before).toBeGreaterThan(0);
      await as(hr, (s) =>
        assignTraining(s, {
          personIds: [team.persons.asha, team.persons.bala, team.persons.chetan],
          trainingId: electrical,
          dueOn: '2027-02-16',
        }),
      );
      for (const skill of (await as(hr, listSkills)).slice(0, 3)) {
        await as(asha, (s) =>
          proposeSkill(s, { personId: team.persons.asha, skillId: skill.id, level: 1, note: '' }),
        );
      }
      // A week later the new assignments are overdue and the proposals wait.
      pin('2027-02-23');
      const seen = await as(lead, learningWork);
      expect(seen.teamOverdue!.count).toBeGreaterThanOrEqual(3);
      expect(seen.toConfirm!.count).toBeGreaterThanOrEqual(2);
      expect(await queries(() => as(lead, learningWork))).toBe(before);
    });
  });

  describe('reminders when a message cannot be written', () => {
    it('go out for everyone else, and are tried again for the one', async () => {
      pin('2029-12-02'); // 60 days before the first-aid certificate of bala runs out
      await t.client.pool.query(`
        create function learning_test_refuse() returns trigger language plpgsql as
        $f$ begin
          if new.user_id = '${bala.userId}' then raise exception 'refused by the test'; end if;
          return new;
        end $f$`);
      await t.client.pool.query(
        `create trigger learning_test_refuse before insert on notifications
         for each row execute function learning_test_refuse()`,
      );
      const first = await runLearningReminders(db(), { now: clock });
      await t.client.pool.query('drop trigger learning_test_refuse on notifications');
      await t.client.pool.query('drop function learning_test_refuse()');
      expect(first.certificates).toBe(0);
      expect(first.assignments).toBeGreaterThan(0);
      const second = await runLearningReminders(db(), { now: clock });
      expect(second.certificates).toBe(1);
    });
  });

  describe('company-wide set-up', () => {
    it('is closed to a grant that covers one legal entity only', async () => {
      const scoped: Actor = {
        ...hr,
        grants: hr.grants.map((g) => ({
          ...g,
          scopeType: 'entity' as const,
          scopeRef: team.entityId,
        })),
      };
      expect(await refusal(as(scoped, listRules))).toBe('errors.core.accessDenied');
      expect(
        await refusal(
          as(scoped, (s) =>
            saveCourseItem(s, {
              trainingId: induction,
              kind: 'link',
              title: 'x',
              url: 'https://example.com/x',
              sortOrder: 9,
            }),
          ),
        ),
      ).toBe('errors.core.accessDenied');
    });
  });

  describe('courses', () => {
    it('take only secure links, and finishing every item completes a training without questions', async () => {
      pin('2027-03-01');
      const item = {
        trainingId: induction,
        kind: 'link' as const,
        title: 'Site rules',
        url: 'javascript:alert(1)',
        sortOrder: 0,
      };
      expect(await refusal(as(hr, (s) => saveCourseItem(s, item)))).toBe('errors.learning.badLink');
      const one = await as(hr, (s) =>
        saveCourseItem(s, { ...item, url: 'https://example.com/site-rules' }),
      );
      const two = await as(hr, (s) =>
        saveCourseItem(s, { ...item, title: 'PPE', url: 'https://example.com/ppe', sortOrder: 1 }),
      );
      await as(lead, (s) =>
        assignTraining(s, {
          personIds: [team.persons.bala],
          trainingId: induction,
          dueOn: '2027-03-31',
        }),
      );
      expect(await as(bala, (s) => markItemDone(s, one.id))).toEqual({ completed: false });
      expect(await as(bala, (s) => markItemDone(s, two.id))).toEqual({ completed: true });
      expect(await rowOf('bala', induction)).toMatchObject({ completionKind: 'course' });

      // Assigned again, nothing counts as done until it is done again.
      await as(lead, (s) =>
        assignTraining(s, {
          personIds: [team.persons.bala],
          trainingId: induction,
          dueOn: '2027-04-30',
        }),
      );
      const fresh = await as(bala, (s) => courseView(s, induction));
      expect(fresh.items.map((i) => i.done)).toEqual([false, false]);
      expect(await as(bala, (s) => markItemDone(s, one.id))).toEqual({ completed: false });
      expect(await as(bala, (s) => markItemDone(s, two.id))).toEqual({ completed: true });
    });

    it('accept an uploaded video only when the file is one, under its own key', async () => {
      const made = await as(hr, (s) =>
        saveCourseItem(s, {
          trainingId: induction,
          kind: 'video_file',
          title: 'Harness check',
          url: null,
          sortOrder: 2,
        }),
      );
      const deps = { store: storage.store };
      const file = { fileName: 'harness.mp4', mediaType: 'video/mp4', sizeBytes: 16 };
      const mp4 = new Uint8Array([0, 0, 0, 16, 0x66, 0x74, 0x79, 0x70, 1, 2, 3, 4, 5, 6, 7, 8]);
      const bad = await as(hr, (s) => requestVideoUpload(s, made.id, file, deps));
      await storage.store.put(bad.key, PDF, { contentType: 'video/mp4' });
      expect(
        await refusal(
          as(hr, (s) =>
            completeVideoUpload(s, made.id, { key: bad.key, mediaType: 'video/mp4' }, deps),
          ),
        ),
      ).toBe('errors.learning.videoType');
      expect(
        await refusal(
          as(hr, (s) =>
            completeVideoUpload(
              s,
              made.id,
              { key: 'documents/other', mediaType: 'video/mp4' },
              deps,
            ),
          ),
        ),
      ).toBe('errors.core.notFound');
      const good = await as(hr, (s) => requestVideoUpload(s, made.id, file, deps));
      await storage.store.put(good.key, mp4, { contentType: 'video/mp4' });
      await as(hr, (s) =>
        completeVideoUpload(s, made.id, { key: good.key, mediaType: 'video/mp4' }, deps),
      );
    });
  });

  describe('after something is taken back, corrected or changed', () => {
    const training = async (name: string) =>
      (
        await as(hr, (s) =>
          saveTraining(s, { name, category: 'safety', description: '', active: true }),
        )
      ).id;
    const assign = (person: keyof TeamFixture['persons'], trainingId: string, dueOn: string) =>
      as(hr, (s) => assignTraining(s, { personIds: [team.persons[person]], trainingId, dueOn }));
    const yard = async (trainingId: string, date: string) =>
      (
        await as(hr, (s) =>
          saveSession(s, {
            trainingId,
            mode: 'classroom',
            startsLocal: `${date}T10:00`,
            endsLocal: `${date}T12:00`,
            trainerPersonId: null,
            trainerName: 'Outside trainer',
            place: 'Yard',
            link: '',
            seats: 5,
          }),
        )
      ).id;
    const question = (trainingId: string, over: { id?: string; text?: string; swap?: boolean }) =>
      as(hr, (s) =>
        saveQuestion(s, {
          ...(over.id ? { id: over.id } : {}),
          trainingId,
          text: over.text ?? 'Who checks the ladder?',
          options: over.swap ? ['Nobody', 'The climber'] : ['The climber', 'Nobody'],
          correct: [over.swap ? 1 : 0],
          sortOrder: 0,
          active: true,
        }),
      );
    let ladder = '';
    let questionId = '';

    it('asks afresh, never with the old date, once a closed training is needed again', async () => {
      pin('2028-01-01');
      const rescue = await training('Rescue from height');
      // Given by hand and taken back long before a rule asks for it.
      await assign('asha', rescue, '2028-01-31');
      await as(hr, async (s) => cancelAssignment(s, (await rowOf('asha', rescue)).id));
      pin('2028-02-01');
      const [l7] = await db()
        .select({ id: grades.id })
        .from(grades)
        .where(and(eq(grades.orgId, t.orgId), eq(grades.code, 'L7')));
      await as(hr, (s) =>
        saveRule(s, {
          name: 'Rescue for technicians',
          trainingId: rescue,
          gradeIds: [l7!.id],
          departmentIds: [],
          positionIds: [],
          locationIds: [],
          legalEntityIds: [team.entityId],
          joinersOnly: false,
          dueDays: 30,
          joinerDueDays: null,
          repeatMonths: null,
          effectiveFrom: '2028-02-01',
        }),
      );
      await runAssignmentSync(db(), { now: clock });
      expect(await rowOf('asha', rescue)).toMatchObject({
        cycle: 2,
        source: 'rule',
        dueOn: '2028-03-02',
      });
      const active = (on: boolean) =>
        as(hr, (s) =>
          saveTraining(s, {
            id: rescue,
            name: 'Rescue from height',
            category: 'safety',
            description: '',
            active: on,
          }),
        );
      pin('2028-04-01');
      await active(false);
      await runAssignmentSync(db(), { now: clock });
      expect(await rowOf('asha', rescue)).toMatchObject({ cancelledOn: '2028-04-01' });
      pin('2029-04-01');
      await active(true);
      await runAssignmentSync(db(), { now: clock });
      expect(await rowOf('asha', rescue)).toMatchObject({
        cycle: 3,
        cancelledOn: null,
        dueOn: '2029-05-01',
      });
      expect((await runAssignmentSync(db(), { now: clock })).created).toBe(0);
    });

    it('replaces a wrong certificate with its correction, whatever the dates', async () => {
      pin('2029-04-02');
      const types = await as(hr, listCertificationTypes);
      const permit = types.find((x) => x.name === 'Electrical work permit')!.id;
      const deps = { store: storage.store };
      const wrong = await as(hr, (s) =>
        proposeCertification(s, {
          personId: team.persons.dev,
          certificationTypeId: permit,
          issuer: 'Demo Safety Institute',
          certificateNumber: 'DEMO-EWP-1',
          issuedOn: '2029-04-01',
          expiresOn: '2032-03-31',
        }),
      );
      await as(hr, (s) =>
        storeCertificateFile(
          s,
          wrong.id,
          { fileName: 'permit.pdf', mediaType: 'application/pdf', bytes: PDF },
          deps,
        ),
      );
      const right = {
        id: wrong.id,
        issuer: 'Demo Safety Institute',
        certificateNumber: 'DEMO-EWP-1',
        issuedOn: '2029-04-01',
        expiresOn: '2030-03-31',
        reason: 'The paper says 2030.',
      };
      expect(await refusal(as(dev, (s) => correctCertification(s, right)))).toBe(
        'errors.core.accessDenied',
      );
      expect(await refusal(as(hr, (s) => correctCertification(s, { ...right, reason: ' ' })))).toBe(
        'errors.learning.reasonRequired',
      );
      const made = await as(hr, (s) => correctCertification(s, right));
      const mine = await as(dev, myLearning);
      expect(
        mine.certifications
          .filter((c) => c.certificationTypeId === permit)
          .map((c) => [c.status, c.expiresOn]),
      ).toEqual([
        ['confirmed', '2030-03-31'],
        ['corrected', '2032-03-31'],
      ]);
      expect((await as(dev, (s) => certificateDownload(s, made.id, deps))).fileName).toBe(
        'permit.pdf',
      );
      expect(await refusal(as(hr, (s) => correctCertification(s, right)))).toBe(
        'errors.learning.cannotCorrect',
      );
      const trail = await db().select().from(auditLog).where(eq(auditLog.entityId, made.id));
      expect(trail.map((a) => a.action)).toContain('correct');
    });

    it('never costs an attempt when a question is edited', async () => {
      pin('2029-04-03');
      ladder = await training('Ladder rules');
      await as(hr, (s) =>
        saveAssessment(s, {
          trainingId: ladder,
          passPercent: 60,
          attemptsAllowed: 1,
          active: true,
        }),
      );
      questionId = (await question(ladder, {})).id;
      await assign('asha', ladder, '2029-05-01');
      const started = await as(asha, (s) => startAttempt(s, ladder));
      const ids = (options: { id: string; text: string }[]) =>
        Object.fromEntries(options.map((o) => [o.text, o.id]));
      const before = ids(started.questions[0]!.options);
      // The same choices in another order are the same question: ids and the attempt stay.
      await question(ladder, { id: questionId, swap: true });
      const open = (await as(asha, (s) => myAssessment(s, ladder)))!.open!;
      expect(open.attemptId).toBe(started.attemptId);
      expect(ids(open.questions[0]!.options)).toEqual(before);
      const closedBefore = await noticesOf(asha, 'learning.notice.attempt_closed');
      await question(ladder, { id: questionId, text: 'Who checks a ladder before use?' });
      expect(await noticesOf(asha, 'learning.notice.attempt_closed')).toBe(closedBefore + 1);
      expect(await as(asha, (s) => myAssessment(s, ladder))).toMatchObject({
        open: null,
        attemptsUsed: 0,
      });
      expect(
        await refusal(
          as(asha, (s) => submitAttempt(s, { attemptId: started.attemptId, answers: {} })),
        ),
      ).toBe('errors.learning.attemptClosed');
    });

    it('lets a send and a cancel of the same round meet without a deadlock', async () => {
      const attempt = await as(asha, (s) => startAttempt(s, ladder));
      const round = await rowOf('asha', ladder);
      let locked!: () => void;
      let go!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const mayCancel = new Promise<void>((resolve) => (go = resolve));
      // The canceller holds the assignment before the send begins: the worst order to meet in.
      const cancelling = as(hr, async (s) => {
        await lockAssignments(s, [round.id]);
        locked();
        await mayCancel;
        await cancelAssignment(s, round.id);
      });
      await isLocked;
      const sending = refusal(
        as(asha, (s) => submitAttempt(s, { attemptId: attempt.attemptId, answers: {} })),
      );
      await new Promise((resolve) => setTimeout(resolve, 500));
      go();
      await cancelling;
      expect(await sending).toBe('errors.learning.attemptClosed');
    });

    it('says when attendance did not count, and lets the training administrator count it', async () => {
      pin('2029-05-01');
      const drill = await training('Evacuation drill');
      const session = await yard(drill, '2029-05-02');
      await as(hr, (s) =>
        nominate(s, { sessionId: session, personIds: [team.persons.chetan, team.persons.dev] }),
      );
      pin('2029-05-04');
      await assign('chetan', drill, '2029-05-31');
      const mark = (attendance: 'attended' | null) =>
        as(hr, (s) =>
          markAttendance(s, {
            sessionId: session,
            marks: [
              { personId: team.persons.chetan, attendance },
              { personId: team.persons.dev, attendance },
            ],
          }),
        );
      await mark('attended');
      const seat = async () =>
        (await as(hr, (s) => getSession(s, session))).roster.find(
          (r) => r.personId === team.persons.chetan,
        )!;
      const round = await rowOf('chetan', drill);
      expect((await seat()).notCounted).toEqual({ assignmentId: round.id, canCredit: true });
      const shown = await as(hr, (s) => assignmentsOfPerson(s, team.persons.chetan));
      expect(shown.find((a) => a.id === round.id)!.uncounted).toEqual({
        sessionId: session,
        heldOn: '2029-05-02',
      });
      const credit = { assignmentId: round.id, sessionId: session };
      expect(await refusal(as(lead, (s) => creditAttendance(s, credit)))).toBe(
        'errors.core.accessDenied',
      );
      await as(hr, (s) => creditAttendance(s, credit));
      expect(await rowOf('chetan', drill)).toMatchObject({
        completedOn: '2029-05-02',
        completionKind: 'session',
      });
      expect((await seat()).notCounted).toBeNull();
      expect(await refusal(as(hr, (s) => creditAttendance(s, credit)))).toBe(
        'errors.learning.nothingToCredit',
      );
      // Marked against the wrong session: the marks come off, what they completed is open again,
      // and the session can be called off.
      expect((await as(hr, (s) => getSession(s, session))).session.status).toBe('completed');
      await mark(null);
      expect((await rowOf('chetan', drill)).completedOn).toBeNull();
      expect((await seat()).attendance).toBeNull();
      expect((await as(hr, (s) => getSession(s, session))).session.status).toBe('scheduled');
      await as(hr, (s) => cancelSession(s, session));
    });

    it('offers no start on a round a session has already completed', async () => {
      pin('2029-06-01');
      const harness = await training('Harness care');
      await assign('bala', harness, '2029-06-30');
      const session = await yard(harness, '2029-06-02');
      await as(hr, (s) => nominate(s, { sessionId: session, personIds: [team.persons.bala] }));
      pin('2029-06-02', '13:00');
      await as(hr, (s) =>
        markAttendance(s, {
          sessionId: session,
          marks: [{ personId: team.persons.bala, attendance: 'attended' }],
        }),
      );
      // The assessment is added after the round was done.
      await as(hr, (s) =>
        saveAssessment(s, {
          trainingId: harness,
          passPercent: 60,
          attemptsAllowed: 1,
          active: true,
        }),
      );
      expect(await as(bala, (s) => myAssessment(s, harness))).toMatchObject({
        done: true,
        passed: false,
        open: null,
      });
      expect(await refusal(as(bala, (s) => startAttempt(s, harness)))).toBe(
        'errors.learning.alreadyPassed',
      );
    });

    it('gives no fresh attempts by taking a round back and giving it again', async () => {
      pin('2029-07-01');
      const winch = await training('Winch care');
      await as(hr, (s) =>
        saveAssessment(s, { trainingId: winch, passPercent: 60, attemptsAllowed: 1, active: true }),
      );
      await question(winch, {});
      await assign('bala', winch, '2029-07-31');
      const first = await as(bala, (s) => startAttempt(s, winch));
      await as(bala, (s) => submitAttempt(s, { attemptId: first.attemptId, answers: {} }));
      await as(lead, async (s) => cancelAssignment(s, (await rowOf('bala', winch)).id));
      await as(lead, (s) =>
        assignTraining(s, {
          personIds: [team.persons.bala],
          trainingId: winch,
          dueOn: '2029-08-31',
        }),
      );
      expect(await as(bala, (s) => myAssessment(s, winch))).toMatchObject({ attemptsUsed: 1 });
      expect(await refusal(as(bala, (s) => startAttempt(s, winch)))).toBe(
        'errors.learning.noAttemptsLeft',
      );
      // Only the training administrator gives another.
      await as(hr, async (s) => grantAttempt(s, (await rowOf('bala', winch)).id));
      await as(bala, (s) => startAttempt(s, winch));
    });

    it('lets nobody take back their own, or give it to themself again', async () => {
      pin('2029-07-02');
      const own = await addEmployeeLogin(t, {
        name: team.names.chetan,
        personId: team.persons.chetan,
        roleKey: 'hr_admin',
      });
      const pulley = await training('Pulley care');
      await assign('chetan', pulley, '2029-07-31');
      const round = await rowOf('chetan', pulley);
      expect(await refusal(as(own, (s) => cancelAssignment(s, round.id)))).toBe(
        'errors.learning.ownAssignment',
      );
      await as(hr, (s) => cancelAssignment(s, round.id));
      const again = as(own, (s) =>
        assignTraining(s, {
          personIds: [team.persons.chetan],
          trainingId: pulley,
          dueOn: '2029-08-31',
        }),
      );
      expect(await refusal(again)).toBe('errors.learning.ownAssignment');
      // Closed by the system instead (the rule that asked for it ended): no person's decision stands.
      await db()
        .update(learningAssignments)
        .set({ cancelledWhy: 'rule' })
        .where(eq(learningAssignments.id, round.id));
      await as(own, (s) =>
        assignTraining(s, {
          personIds: [team.persons.chetan],
          trainingId: pulley,
          dueOn: '2029-08-31',
        }),
      );
      expect((await rowOf('chetan', pulley)).cancelledOn).toBeNull();

      // A later round closed by the system does not lift one a person took back before it.
      await as(hr, async (s) => cancelAssignment(s, (await rowOf('chetan', pulley)).id));
      await as(hr, (s) =>
        assignTraining(s, {
          personIds: [team.persons.chetan],
          trainingId: pulley,
          dueOn: '2029-09-30',
        }),
      );
      const later = await rowOf('chetan', pulley);
      await db()
        .update(learningAssignments)
        .set({ cancelledOn: '2029-07-02', cancelledWhy: 'rule' })
        .where(eq(learningAssignments.id, later.id));
      const selfAssign = () =>
        as(own, (s) =>
          assignTraining(s, {
            personIds: [team.persons.chetan],
            trainingId: pulley,
            dueOn: '2029-10-31',
          }),
        );
      expect(await refusal(selfAssign())).toBe('errors.learning.ownAssignment');
    });

    it('lets nobody clear a round of their own by ending the rule that asked for it', async () => {
      pin('2029-07-02');
      const own = await addEmployeeLogin(t, {
        name: team.names.head,
        personId: team.persons.head,
        roleKey: 'hr_admin',
      });
      const ladder = await training('Ladder care');
      await assign('head', ladder, '2029-07-31');
      const rule = await as(own, (s) =>
        saveRule(s, {
          name: 'Ladder care for all',
          trainingId: ladder,
          gradeIds: [],
          departmentIds: [],
          positionIds: [],
          locationIds: [],
          legalEntityIds: [team.entityId],
          joinersOnly: false,
          dueDays: 30,
          joinerDueDays: null,
          repeatMonths: null,
          effectiveFrom: '2029-07-02',
        }),
      );
      await as(own, (s) => endRule(s, rule.id, '2029-07-02'));
      // As the job leaves a round whose rule no longer asks.
      await db()
        .update(learningAssignments)
        .set({ cancelledOn: '2029-07-02', cancelledWhy: 'rule', ruleId: rule.id, source: 'rule' })
        .where(eq(learningAssignments.id, (await rowOf('head', ladder)).id));
      const selfAssign = as(own, (s) =>
        assignTraining(s, {
          personIds: [team.persons.head],
          trainingId: ladder,
          dueOn: '2029-08-31',
        }),
      );
      expect(await refusal(selfAssign)).toBe('errors.learning.ownAssignment');
      // Anyone else may still give it.
      await assign('head', ladder, '2029-08-31');
    });

    it('never opens a second round beside one opened again', async () => {
      pin('2029-07-03');
      const cable = await training('Cable care');
      await assign('bala', cable, '2029-07-31');
      const session = await yard(cable, '2029-07-04');
      await as(hr, (s) => nominate(s, { sessionId: session, personIds: [team.persons.bala] }));
      pin('2029-07-04', '13:00');
      const mark = (attendance: 'attended' | null) =>
        as(hr, (s) =>
          markAttendance(s, {
            sessionId: session,
            marks: [{ personId: team.persons.bala, attendance }],
          }),
        );
      await mark('attended');
      await assign('bala', cable, '2029-08-31');
      await as(hr, async (s) => cancelAssignment(s, (await rowOf('bala', cable)).id));
      await mark(null);
      expect(await assign('bala', cable, '2029-09-30')).toEqual({ assigned: 0, skipped: 1 });
      const open = (await rowsOf(cable)).filter((r) => !r.completedOn && !r.cancelledOn);
      expect(open.map((r) => r.cycle)).toEqual([1]);
    });

    it('counts no session older than the training would be good for', async () => {
      pin('2029-07-05');
      const winter = await training('Cold weather work');
      const session = await yard(winter, '2029-07-06');
      await as(hr, (s) => nominate(s, { sessionId: session, personIds: [team.persons.dev] }));
      pin('2029-07-06', '13:00');
      await as(hr, (s) =>
        markAttendance(s, {
          sessionId: session,
          marks: [{ personId: team.persons.dev, attendance: 'attended' }],
        }),
      );
      pin('2030-08-01');
      await assign('dev', winter, '2030-08-31');
      const round = await rowOf('dev', winter);
      const seat = (await as(hr, (s) => getSession(s, session))).roster[0]!;
      expect(seat.notCounted).toBeNull();
      const credit = { assignmentId: round.id, sessionId: session };
      expect(await refusal(as(hr, (s) => creditAttendance(s, credit)))).toBe(
        'errors.learning.nothingToCredit',
      );
    });

    it('takes a changed rule’s open rows along with it', async () => {
      pin('2030-08-02');
      const rule = (await as(hr, listRules)).find((r) => r.name === 'Rescue for technicians')!;
      const changed = await as(hr, (s) =>
        saveRule(s, {
          replaces: rule.id,
          name: rule.name,
          trainingId: rule.trainingId,
          gradeIds: [...rule.gradeIds],
          departmentIds: [],
          positionIds: [],
          locationIds: [],
          legalEntityIds: [...rule.legalEntityIds],
          joinersOnly: false,
          dueDays: 20,
          joinerDueDays: null,
          repeatMonths: null,
          effectiveFrom: '2030-08-02',
        }),
      );
      expect((await rowOf('asha', rule.trainingId)).ruleId).toBe(changed.id);
    });
  });
});
