import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TRPCError } from '@trpc/server';
import { learningQuestionKeys, learningQuestions, orgs, people } from '@solarhr/db';
import { eq } from '@solarhr/db/orm';
import { businessDate } from '@solarhr/core';
import {
  databaseTestGate,
  createSeededTestDatabase,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { addDays } from '@solarhr/module-learning';
import { grantRole, seedLearningForTest } from '@solarhr/module-learning/testing';
import { createCallerFactory, type Context, type SessionUser } from '../trpc';
import { appRouter } from './_app';

const createCaller = createCallerFactory(appRouter);
const gate = await databaseTestGate();

type Caller = ReturnType<typeof createCaller>;
type Call = (c: Caller) => Promise<unknown>;

const ID = '00000000-0000-4000-8000-000000000001';
const DAY = '2027-03-01';
const FILE = { fileName: 'a.pdf', mediaType: 'application/pdf', sizeBytes: 10 };
const SESSION = {
  trainingId: ID,
  mode: 'classroom' as const,
  startsLocal: '2027-03-01T10:00',
  endsLocal: '2027-03-01T12:00',
  trainerPersonId: null,
  trainerName: 'Outside trainer',
  place: 'Room',
  link: '',
  seats: 5,
};
const NONE = {
  gradeIds: [],
  departmentIds: [],
  positionIds: [],
  locationIds: [],
  legalEntityIds: [],
};

/**
 * Who a procedure is for. `own`: every staff role (the services then hold each call to the person's
 * own records, their reporting line, or the session they train).
 */
type Who = 'own' | 'reader' | 'confirmer' | 'assigner' | 'sessionDesk' | 'setUp';
const LINE = ['admin', 'hradmin', 'hrexec', 'manager', 'director'];
const COMPANY = ['admin', 'hradmin'];
const ROLES = [...LINE, 'interviewer', 'payroll', 'employee'];
const MAY: Record<Who, string[]> = {
  own: ROLES,
  reader: LINE,
  confirmer: LINE,
  assigner: LINE,
  sessionDesk: COMPANY,
  setUp: COMPANY,
};

/** One minimal, well-formed call per procedure. A new procedure without an entry fails the test below. */
const calls: Record<string, [Who, Call]> = {
  'learning.mine': ['own', (c) => c.learning.mine()],
  'learning.home': ['own', (c) => c.learning.home()],
  'learning.catalogue.list': ['own', (c) => c.learning.catalogue.list()],
  'learning.catalogue.skills': ['own', (c) => c.learning.catalogue.skills()],
  'learning.catalogue.certificationTypes': [
    'own',
    (c) => c.learning.catalogue.certificationTypes(),
  ],
  'learning.catalogue.trainings': ['own', (c) => c.learning.catalogue.trainings()],
  'learning.catalogue.course': ['own', (c) => c.learning.catalogue.course({ trainingId: ID })],
  'learning.catalogue.openItem': ['own', (c) => c.learning.catalogue.openItem({ itemId: ID })],
  'learning.catalogue.itemDone': ['own', (c) => c.learning.catalogue.itemDone({ itemId: ID })],
  'learning.record.levels': ['own', (c) => c.learning.record.levels()],
  'learning.record.get': ['own', (c) => c.learning.record.get({ personId: ID })],
  'learning.record.assignments': ['own', (c) => c.learning.record.assignments({ personId: ID })],
  'learning.record.scores': ['own', (c) => c.learning.record.scores({ personId: ID })],
  'learning.record.proposeSkill': [
    'own',
    (c) => c.learning.record.proposeSkill({ personId: ID, skillId: ID, level: 1, note: '' }),
  ],
  'learning.record.proposeCertification': [
    'own',
    (c) =>
      c.learning.record.proposeCertification({
        personId: ID,
        certificationTypeId: ID,
        issuer: 'Demo',
        certificateNumber: '',
        issuedOn: DAY,
        expiresOn: null,
      }),
  ],
  'learning.record.requestUpload': [
    'own',
    (c) => c.learning.record.requestUpload({ certificationId: ID, ...FILE }),
  ],
  'learning.record.completeUpload': [
    'own',
    (c) => c.learning.record.completeUpload({ certificationId: ID, intentId: ID }),
  ],
  'learning.record.download': ['own', (c) => c.learning.record.download({ certificationId: ID })],
  'learning.record.withdraw': ['own', (c) => c.learning.record.withdraw({ kind: 'skill', id: ID })],
  'learning.record.correct': [
    'confirmer',
    (c) =>
      c.learning.record.correct({
        id: ID,
        issuer: 'Demo Safety Institute',
        certificateNumber: '',
        issuedOn: DAY,
        expiresOn: null,
        reason: 'A typing mistake',
      }),
  ],
  'learning.record.proposals': ['confirmer', (c) => c.learning.record.proposals()],
  'learning.record.decide': [
    'confirmer',
    (c) =>
      c.learning.record.decide({
        kind: 'skill',
        id: ID,
        confirm: true,
        note: '',
        documentId: null,
      }),
  ],
  'learning.record.expiry': ['reader', (c) => c.learning.record.expiry()],
  'learning.record.matrix': ['reader', (c) => c.learning.record.matrix({})],
  'learning.assignments.tracking': [
    'reader',
    (c) => c.learning.assignments.tracking({ view: 'team' }),
  ],
  'learning.assignments.export': ['reader', (c) => c.learning.assignments.export({ view: 'team' })],
  'learning.assignments.people': ['assigner', (c) => c.learning.assignments.people()],
  'learning.assignments.assign': [
    'assigner',
    (c) => c.learning.assignments.assign({ personIds: [ID], trainingId: ID, dueOn: DAY }),
  ],
  'learning.assignments.grantAttempt': [
    'setUp',
    (c) => c.learning.assignments.grantAttempt({ assignmentId: ID }),
  ],
  'learning.assignments.creditAttendance': [
    'sessionDesk',
    (c) => c.learning.assignments.creditAttendance({ assignmentId: ID, sessionId: ID }),
  ],
  'learning.assignments.cancel': ['assigner', (c) => c.learning.assignments.cancel({ id: ID })],
  'learning.sessions.list': ['own', (c) => c.learning.sessions.list({ from: DAY, to: DAY })],
  'learning.sessions.get': ['own', (c) => c.learning.sessions.get({ id: ID })],
  'learning.sessions.nominate': [
    'own',
    (c) => c.learning.sessions.nominate({ sessionId: ID, personIds: [ID] }),
  ],
  'learning.sessions.withdraw': [
    'own',
    (c) => c.learning.sessions.withdraw({ sessionId: ID, personId: ID }),
  ],
  'learning.sessions.attendance': [
    'own',
    (c) =>
      c.learning.sessions.attendance({
        sessionId: ID,
        marks: [{ personId: ID, attendance: 'attended' }],
      }),
  ],
  'learning.sessions.feedback': [
    'own',
    (c) => c.learning.sessions.feedback({ sessionId: ID, rating: 5, comment: '' }),
  ],
  'learning.sessions.trainers': ['sessionDesk', (c) => c.learning.sessions.trainers()],
  'learning.sessions.save': ['sessionDesk', (c) => c.learning.sessions.save(SESSION)],
  'learning.sessions.cancel': ['sessionDesk', (c) => c.learning.sessions.cancel({ id: ID })],
  'learning.assessment.mine': ['own', (c) => c.learning.assessment.mine({ trainingId: ID })],
  'learning.assessment.start': ['own', (c) => c.learning.assessment.start({ trainingId: ID })],
  'learning.assessment.submit': [
    'own',
    (c) => c.learning.assessment.submit({ attemptId: ID, answers: {} }),
  ],
  'learning.assessment.certificate': [
    'own',
    (c) => c.learning.assessment.certificate({ attemptId: ID }),
  ],
  'learning.setup.options': ['setUp', (c) => c.learning.setup.options()],
  'learning.setup.settings': ['setUp', (c) => c.learning.setup.settings()],
  'learning.setup.saveSettings': [
    'setUp',
    (c) =>
      c.learning.setup.saveSettings({
        certReminderDays: [30],
        dueSoonDays: 14,
        renewalLeadDays: 30,
        overdueRepeatDays: 7,
        creditMonths: 12,
        skillLevels: ['One', 'Two'],
      }),
  ],
  'learning.setup.saveSkill': [
    'setUp',
    (c) =>
      c.learning.setup.saveSkill({
        id: ID,
        name: 'x',
        category: '',
        description: '',
        active: true,
      }),
  ],
  'learning.setup.saveCertificationType': [
    'setUp',
    (c) =>
      c.learning.setup.saveCertificationType({
        id: ID,
        name: 'x',
        description: '',
        defaultIssuer: '',
        validityMonths: null,
        safetyCritical: false,
        requiresDocument: true,
        active: true,
      }),
  ],
  'learning.setup.saveTraining': [
    'setUp',
    (c) =>
      c.learning.setup.saveTraining({
        id: ID,
        name: 'x',
        category: 'other',
        description: '',
        active: true,
      }),
  ],
  'learning.setup.requirements': ['setUp', (c) => c.learning.setup.requirements()],
  'learning.setup.addRequirement': [
    'setUp',
    (c) =>
      c.learning.setup.addRequirement({
        positionId: ID,
        certificationTypeId: ID,
        skillId: null,
        minLevel: null,
        effectiveFrom: DAY,
      }),
  ],
  'learning.setup.endRequirement': ['setUp', (c) => c.learning.setup.endRequirement({ id: ID })],
  'learning.setup.rules': ['setUp', (c) => c.learning.setup.rules()],
  'learning.setup.saveRule': [
    'setUp',
    (c) =>
      c.learning.setup.saveRule({
        ...NONE,
        name: 'x',
        trainingId: ID,
        joinersOnly: false,
        dueDays: 1,
        joinerDueDays: null,
        repeatMonths: null,
        effectiveFrom: DAY,
      }),
  ],
  'learning.setup.endRule': ['setUp', (c) => c.learning.setup.endRule({ id: ID })],
  'learning.setup.saveItem': [
    'setUp',
    (c) =>
      c.learning.setup.saveItem({
        trainingId: ID,
        kind: 'link',
        title: 'x',
        url: 'https://example.com',
        sortOrder: 0,
      }),
  ],
  'learning.setup.removeItem': ['setUp', (c) => c.learning.setup.removeItem({ id: ID })],
  'learning.setup.requestMaterial': [
    'setUp',
    (c) => c.learning.setup.requestMaterial({ itemId: ID, ...FILE }),
  ],
  'learning.setup.completeMaterial': [
    'setUp',
    (c) => c.learning.setup.completeMaterial({ itemId: ID, intentId: ID }),
  ],
  'learning.setup.requestVideo': [
    'setUp',
    (c) => c.learning.setup.requestVideo({ itemId: ID, ...FILE, mediaType: 'video/mp4' }),
  ],
  'learning.setup.completeVideo': [
    'setUp',
    (c) => c.learning.setup.completeVideo({ itemId: ID, key: 'x', mediaType: 'video/mp4' }),
  ],
  'learning.setup.plans': ['setUp', (c) => c.learning.setup.plans()],
  'learning.setup.savePlan': [
    'setUp',
    (c) =>
      c.learning.setup.savePlan({
        id: ID,
        name: 'x',
        gradeIds: [ID],
        positionIds: [],
        trainingIds: [ID],
        active: true,
      }),
  ],
  'learning.setup.assessment': ['setUp', (c) => c.learning.setup.assessment({ trainingId: ID })],
  'learning.setup.saveAssessment': [
    'setUp',
    (c) =>
      c.learning.setup.saveAssessment({
        trainingId: ID,
        passPercent: 50,
        attemptsAllowed: 1,
        active: true,
      }),
  ],
  'learning.setup.saveQuestion': [
    'setUp',
    (c) =>
      c.learning.setup.saveQuestion({
        trainingId: ID,
        text: 'x',
        options: ['a', 'b'],
        correct: [0],
        sortOrder: 0,
        active: true,
      }),
  ],
};

describe.skipIf(!gate.available)('learning router (database)', () => {
  let t: SeededTestDatabase;

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await t.client.db.update(orgs).set({ requireStaffMfa: false });
    await seedLearningForTest(t);
    await grantRole(t, 'hrexec', 'hr_executive');
  }, 300_000);
  afterAll(() => t?.drop());

  const contextFor = (session: SessionUser | null): Context => ({
    pingDb: () => t.client.ping(),
    getDb: () => t.client.db,
    getSessionUser: async () => session,
    request: { requestId: 'test-request', ipAddress: '10.1.1.1' },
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
  const code = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'OK';
    } catch (error) {
      return error instanceof TRPCError ? error.code : String(error);
    }
  };
  const paths = () =>
    Object.keys(appRouter._def.procedures).filter((k) => k.startsWith('learning.'));

  it('has a permission case for every procedure', () => {
    expect(paths().sort()).toEqual(Object.keys(calls).sort());
  });

  it('refuses signed-out callers on every procedure', async () => {
    const signedOut = createCaller(contextFor(null));
    for (const path of paths())
      expect(await code(calls[path]![1](signedOut)), path).toBe('UNAUTHORIZED');
  });

  it('refuses a candidate everywhere', async () => {
    const caller = as('candidate');
    for (const path of paths()) expect(await code(calls[path]![1](caller)), path).toBe('FORBIDDEN');
  });

  for (const who of ROLES) {
    it(`lets ${who} call what the role allows and nothing else`, async () => {
      const caller = as(who);
      const wrong: string[] = [];
      for (const path of paths()) {
        const [audience, call] = calls[path]!;
        const result = await code(call(caller));
        const allowed = MAY[audience].includes(who);
        // Never a server error: an id that is nobody's answers "not found" or a refusal in words.
        if (allowed === (result === 'FORBIDDEN') || result === 'INTERNAL_SERVER_ERROR') {
          wrong.push(`${path} -> ${result}`);
        }
      }
      expect(wrong, who).toEqual([]);
    }, 120_000);
  }

  it('answers another person, or an id that is no record, with "not found"', async () => {
    const caller = as('employee');
    expect(await code(caller.learning.record.get({ personId: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.learning.sessions.get({ id: ID }))).toBe('NOT_FOUND');
    expect(await code(caller.learning.assessment.certificate({ attemptId: ID }))).toBe('NOT_FOUND');
  });

  it('sends the person taking an assessment nothing that says which choice is right', async () => {
    const hr = as('hradmin');
    const taker = as('employee');
    const [person] = await t.client.db
      .select({ id: people.id })
      .from(people)
      .where(eq(people.userId, t.userId('employee')));
    const { id: trainingId } = await hr.learning.setup.saveTraining({
      name: 'Payload test training',
      category: 'other',
      description: '',
      active: true,
    });
    await hr.learning.setup.saveAssessment({
      trainingId,
      passPercent: 100,
      attemptsAllowed: 3,
      active: true,
    });
    for (const [i, correct] of [[0], [1, 2]].entries()) {
      await hr.learning.setup.saveQuestion({
        trainingId,
        text: `Question ${i + 1}`,
        options: ['First choice', 'Second choice', 'Third choice'],
        correct,
        sortOrder: i,
        active: true,
      });
    }
    await hr.learning.assignments.assign({
      personIds: [person!.id],
      trainingId,
      dueOn: addDays(businessDate('Asia/Kolkata'), 30),
    });

    const answers: Record<string, unknown> = {};
    const keep = async <T>(name: string, call: Promise<T>): Promise<T> => {
      const value = await call;
      answers[name] = value;
      return value;
    };
    await keep('before', taker.learning.assessment.mine({ trainingId }));
    const first = await keep('start', taker.learning.assessment.start({ trainingId }));
    await keep('open', taker.learning.assessment.mine({ trainingId }));
    await keep(
      'wrong',
      taker.learning.assessment.submit({ attemptId: first.attemptId, answers: {} }),
    );
    await keep('after', taker.learning.assessment.mine({ trainingId }));
    await keep('course', taker.learning.catalogue.course({ trainingId }));
    await keep('catalogue', taker.learning.catalogue.list());
    await keep('trainings', taker.learning.catalogue.trainings());
    await keep('mine', taker.learning.mine());
    await keep('home', taker.learning.home());
    await keep('record', taker.learning.record.get({ personId: person!.id }));
    await keep('assignments', taker.learning.record.assignments({ personId: person!.id }));
    await keep('scores', taker.learning.record.scores({ personId: person!.id }));

    const second = await keep('again', taker.learning.assessment.start({ trainingId }));
    const keys = await t.client.db.select().from(learningQuestionKeys);
    const right = new Map(keys.map((k) => [k.questionId, k.correct]));
    const passed = await keep(
      'right',
      taker.learning.assessment.submit({
        attemptId: second.attemptId,
        answers: Object.fromEntries(second.questions.map((q) => [q.id, right.get(q.id)!])),
      }),
    );
    expect(passed.passed).toBe(true);
    await keep('passed', taker.learning.assessment.mine({ trainingId }));
    await keep(
      'certificate',
      taker.learning.assessment.certificate({ attemptId: second.attemptId }),
    );

    // A list of choices may name every id of its question and nothing about them; anywhere else,
    // no id from the key table may appear at all.
    const choices = new Set(
      (await t.client.db.select().from(learningQuestions)).map((q) =>
        q.options
          .map((o) => o.id)
          .sort()
          .join(),
      ),
    );
    const listed: unknown[] = [];
    const withoutChoices = JSON.stringify(answers, (key, value: unknown) => {
      if (key !== 'options' || !Array.isArray(value)) return value;
      listed.push(value);
      for (const option of value) expect(Object.keys(option).sort()).toEqual(['id', 'text']);
      expect(choices).toContain(
        value
          .map((o: { id: string }) => o.id)
          .sort()
          .join(),
      );
      return undefined;
    });
    expect(listed.length).toBeGreaterThan(0);
    const ids = keys.flatMap((k) => k.correct);
    expect(ids.length).toBe(3);
    for (const id of ids) expect(withoutChoices).not.toContain(id);
    expect(withoutChoices).not.toMatch(/correct/i);
  });
});
