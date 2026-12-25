import { and, eq, gte, inArray, isNull, lte, or } from '@solarhr/db/orm';
import {
  departments,
  employments,
  learningPersonCertifications,
  learningPersonSkills,
  learningSessions,
  people,
  positions,
  positionVersions,
} from '@solarhr/db';
import {
  addRequirement,
  assignmentsOfPerson,
  decideRecord,
  giveFeedback,
  listCertificationTypes,
  listPlans,
  listRequirements,
  listRules,
  listSkills,
  listTrainings,
  adminAssessment,
  courseView,
  markAttendance,
  markItemDone,
  nominate,
  proposeCertification,
  proposeSkill,
  saveAssessment,
  saveCourseItem,
  savePlan,
  saveQuestion,
  saveRule,
  saveSession,
  startAttempt,
  storeCertificateFile,
  submitAttempt,
  syncAssignments,
} from '@solarhr/module-learning';
import type { StoryContext, Tally } from '../context';
import { addDays } from '../clock';
import { HR, HR_CHECKER, part, personBySeat, type Chapter, type PersonRef } from './shared';

/*
 * Training, certificates and skills, so the learning screens show how they look in use: rules that
 * assign mandatory training (some of it overdue), a session held with its attendance and feedback
 * and three coming, certificates valid, running out, expired and missing, skills against what seats
 * ask for, one assessment passed and two records waiting to be confirmed. Everything goes through
 * the module's services, as the person named. Nothing is re-made on a later run.
 */

/** The colleague who runs the sessions and marks who came. */
const TRAINER = 'hrexec';
const PDF = Buffer.from('%PDF-1.4\n% invented certificate for the demo\n');

const RULES: readonly {
  name: string;
  training: string;
  /** Department codes; none means everyone. */
  departments: readonly string[];
  dueDays: number;
  joinerDueDays: number | null;
  repeatMonths: number | null;
}[] = [
  {
    name: 'POSH awareness for everyone, every year',
    training: 'Prevention of sexual harassment awareness',
    departments: [],
    dueDays: 45,
    joinerDueDays: 30,
    repeatMonths: 12,
  },
  {
    name: 'Site safety induction for everyone',
    training: 'Site safety induction',
    departments: [],
    dueDays: 90,
    joinerDueDays: 14,
    repeatMonths: null,
  },
  {
    name: 'Working at height for site and engineering teams',
    training: 'Working at height refresher',
    departments: ['ENG', 'SITE', 'PROJ'],
    dueDays: 75,
    joinerDueDays: 14,
    repeatMonths: 24,
  },
  {
    name: 'Electrical safety for site and engineering teams',
    training: 'Electrical safety on DC and AC sides',
    departments: ['ENG', 'SITE', 'PROJ'],
    dueDays: 80,
    joinerDueDays: 30,
    repeatMonths: 36,
  },
];

const ITEMS = [
  {
    training: 'Site safety induction',
    title: 'Site rules and emergency contacts',
    url: 'https://example.com/demo/site-rules',
  },
  {
    training: 'Site safety induction',
    title: 'Personal protective equipment',
    url: 'https://example.com/demo/ppe',
  },
  {
    training: 'Electrical safety on DC and AC sides',
    title: 'Isolation and lock-out steps',
    url: 'https://example.com/demo/isolation',
  },
  {
    training: 'Working at height refresher',
    title: 'Harness, anchor points and ladders',
    url: 'https://example.com/demo/working-at-height',
  },
  {
    training: 'Prevention of sexual harassment awareness',
    title: 'What the law asks of everyone at work',
    url: 'https://example.com/demo/posh',
  },
];

const QUESTIONS = [
  {
    text: 'What do you do before working on a DC string?',
    options: ['Isolate, lock out and test for dead', 'Work quickly', 'Switch off the lights'],
    correct: [0],
  },
  {
    text: 'Which of these can keep a PV circuit live?',
    options: ['Sunlight on the modules', 'A charged battery', 'An empty cable tray'],
    correct: [0, 1],
  },
];

/** Skills by department, so every department's matrix has something to show. */
const SKILL_OF: Record<string, string> = {
  ENG: 'AutoCAD drafting',
  SITE: 'PV module installation',
  PROJ: 'Site safety supervision',
  QA: 'Electrical testing',
};
const OTHER_SKILL = 'Site safety supervision';

interface Cert {
  seat: string;
  type: string;
  /** Days from today to the expiry. */
  expires: number;
}

const CERTIFICATES: readonly Cert[] = [
  { seat: 'POS-0005', type: 'Working at height', expires: 400 },
  { seat: 'POS-0005', type: 'Electrical work permit', expires: 25 },
  { seat: 'POS-0006', type: 'Working at height', expires: -10 },
  { seat: 'POS-0012', type: 'Working at height', expires: 45 },
  { seat: 'POS-0012', type: 'First aid at work', expires: 500 },
  { seat: 'POS-0004', type: 'Electrical work permit', expires: 700 },
];
/** Seats that ask for a height certificate (one of their holders has none). */
const NEEDS_HEIGHT = ['POS-0005', 'POS-0006', 'POS-0007', 'POS-0012'];

export const learningChapter: Chapter = {
  key: 'learning',
  statementBudget: 4220,
  dependsOn: ['people'],
  order: ['rules', 'sessions', 'certificates', 'skills', 'attempts'],
  async run(ctx: StoryContext, tally: Tally): Promise<void> {
    await part(tally, 'training content', () => content(ctx, tally));
    await part(tally, 'training rules', () => rules(ctx, tally));
    await part(tally, 'training sessions', () => sessions(ctx, tally));
    await part(tally, 'the electrical safety assessment', () => attempts(ctx, tally));
    await part(tally, 'certificates', () => certificates(ctx, tally));
    await part(tally, 'skills and seat requirements', () => skills(ctx, tally));
    await part(tally, 'a learning plan', () => plan(ctx, tally));
    ctx.clock.pin(null);
  },
};

async function trainingIds(ctx: StoryContext): Promise<Map<string, string>> {
  const rows = await ctx.as(HR, listTrainings);
  return new Map(rows.map((t) => [t.name, t.id]));
}

async function content(ctx: StoryContext, tally: Tally): Promise<void> {
  const ids = await trainingIds(ctx);
  for (const [i, item] of ITEMS.entries()) {
    const trainingId = ids.get(item.training);
    if (!trainingId) continue;
    const course = await ctx.as(HR, (s) => courseView(s, trainingId));
    if (course.items.some((x) => x.title === item.title)) continue;
    await ctx.as(HR, (s) =>
      saveCourseItem(s, {
        trainingId,
        kind: 'link',
        title: item.title,
        url: item.url,
        sortOrder: i,
      }),
    );
    tally.add('course items');
  }
  const electrical = ids.get('Electrical safety on DC and AC sides');
  if (!electrical) return;
  if (await ctx.as(HR, (s) => adminAssessment(s, electrical))) return;
  await ctx.as(HR, async (s) => {
    await saveAssessment(s, {
      trainingId: electrical,
      passPercent: 70,
      attemptsAllowed: 3,
      active: true,
    });
    for (const [i, q] of QUESTIONS.entries()) {
      await saveQuestion(s, {
        trainingId: electrical,
        text: q.text,
        options: q.options,
        correct: q.correct,
        sortOrder: i,
        active: true,
      });
    }
  });
}

async function rules(ctx: StoryContext, tally: Tally): Promise<void> {
  const ids = await trainingIds(ctx);
  const have = new Set((await ctx.as(HR, listRules)).map((r) => r.name));
  const depts = await ctx.db
    .select({ id: departments.id, code: departments.code })
    .from(departments)
    .where(eq(departments.orgId, ctx.orgId));
  // The rules started two months ago, so some training is done, some due and some late.
  const started = addDays(ctx.today, -60);
  let made = 0;
  for (const rule of RULES) {
    const trainingId = ids.get(rule.training);
    if (have.has(rule.name) || !trainingId) continue;
    ctx.clock.pin(ctx.clock.at(started));
    await ctx.as(HR, (s) =>
      saveRule(s, {
        name: rule.name,
        trainingId,
        gradeIds: [],
        departmentIds: depts.filter((d) => rule.departments.includes(d.code)).map((d) => d.id),
        positionIds: [],
        locationIds: [],
        legalEntityIds: [],
        joinersOnly: false,
        dueDays: rule.dueDays,
        joinerDueDays: rule.joinerDueDays,
        repeatMonths: rule.repeatMonths,
        effectiveFrom: started,
      }),
    );
    made += 1;
    tally.add('rules');
  }
  if (made > 0) {
    ctx.clock.pin(ctx.clock.at(started));
    tally.add('assignments', (await ctx.asSystem((s) => syncAssignments(s))).created);
  }
  ctx.clock.pin(ctx.clock.now);
  tally.add('assignments', (await ctx.asSystem((s) => syncAssignments(s))).created);
}

interface Booking {
  place: string;
  training: string;
  /** Days from today. */
  day: number;
  seats: number;
  book: readonly string[];
}

const SESSIONS: readonly Booking[] = [
  {
    place: 'Training room, Pune (demo)',
    training: 'Prevention of sexual harassment awareness',
    day: -20,
    seats: 20,
    book: ['POS-0004', 'POS-0005', 'POS-0006', 'POS-0012'],
  },
  {
    place: 'Yard, Pune (demo)',
    training: 'Working at height refresher',
    day: 7,
    seats: 12,
    book: ['POS-0005', 'POS-0006', 'POS-0012'],
  },
  {
    place: 'Board room, Pune (demo)',
    training: 'Prevention of sexual harassment awareness',
    day: 30,
    seats: 25,
    book: ['POS-0001', 'POS-0002', 'POS-0009'],
  },
  {
    place: 'Test bay, Pune (demo)',
    training: 'Electrical safety on DC and AC sides',
    day: 55,
    seats: 10,
    book: ['POS-0007', 'POS-0012'],
  },
  // Later dates, so every course still has one ahead six weeks after a release.
  {
    place: 'Yard, Nashik (demo)',
    training: 'Working at height refresher',
    day: 63,
    seats: 12,
    book: ['POS-0005', 'POS-0007'],
  },
  {
    place: 'Training room, Nashik (demo)',
    training: 'Prevention of sexual harassment awareness',
    day: 70,
    seats: 20,
    book: ['POS-0006'],
  },
  {
    place: 'Induction room, Pune (demo)',
    training: 'Site safety induction',
    day: 77,
    seats: 15,
    book: ['POS-0012'],
  },
];

async function sessions(ctx: StoryContext, tally: Tally): Promise<void> {
  const ids = await trainingIds(ctx);
  const trainer = await personBySeat(ctx, 'POS-0003');
  if (!trainer) return;
  for (const plan of SESSIONS) {
    const trainingId = ids.get(plan.training);
    if (!trainingId) continue;
    const [have] = await ctx.db
      .select({ id: learningSessions.id })
      .from(learningSessions)
      .where(and(eq(learningSessions.orgId, ctx.orgId), eq(learningSessions.place, plan.place)));
    if (have) continue;
    const date = addDays(ctx.today, plan.day);
    // Booked before it was held (or today, for one still to come).
    ctx.clock.pin(plan.day < 0 ? ctx.clock.at(addDays(date, -5)) : ctx.clock.now);
    const { id } = await ctx.as(HR, (s) =>
      saveSession(s, {
        trainingId,
        mode: 'classroom',
        startsLocal: `${date}T10:00`,
        endsLocal: `${date}T13:00`,
        trainerPersonId: trainer.personId,
        trainerName: '',
        place: plan.place,
        link: '',
        seats: plan.seats,
      }),
    );
    const booked: PersonRef[] = [];
    for (const seat of plan.book) {
      const person = await personBySeat(ctx, seat);
      if (person && person.personId !== trainer.personId) booked.push(person);
    }
    if (booked.length === 0) continue;
    await ctx.as(HR, (s) =>
      nominate(s, { sessionId: id, personIds: booked.map((p) => p.personId) }),
    );
    tally.add('sessions');
    if (plan.day >= 0) continue;
    ctx.clock.pin(ctx.clock.at(date, '16:00'));
    // The trainer marks who came; the last one booked did not.
    await ctx.as(TRAINER, (s) =>
      markAttendance(s, {
        sessionId: id,
        marks: booked.map((p, i) => ({
          personId: p.personId,
          attendance: i === booked.length - 1 ? ('absent' as const) : ('attended' as const),
        })),
      }),
    );
    for (const key of ['employee', 'manager']) {
      if (!(await ctx.hasUser(key))) continue;
      await ctx.as(key, (s) =>
        giveFeedback(s, {
          sessionId: id,
          rating: key === 'employee' ? 5 : 4,
          comment: key === 'employee' ? 'Clear examples from our own sites.' : '',
        }),
      );
    }
  }
}

/** The employee takes the electrical safety assessment and passes it. */
async function attempts(ctx: StoryContext, tally: Tally): Promise<void> {
  const electrical = (await trainingIds(ctx)).get('Electrical safety on DC and AC sides');
  const sameer = await personBySeat(ctx, 'POS-0005');
  if (!electrical || !sameer || !(await ctx.hasUser('employee'))) return;
  const mine = await ctx.as('employee', (s) => assignmentsOfPerson(s, sameer.personId));
  const open = mine.find((a) => a.trainingId === electrical && !a.completedOn);
  if (!open) return;
  ctx.clock.pin(ctx.clock.now);
  const bank = await ctx.as(HR, (s) => adminAssessment(s, electrical));
  const started = await ctx.as('employee', (s) => startAttempt(s, electrical));
  const answers = Object.fromEntries(
    started.questions.map((q) => [q.id, bank?.questions.find((x) => x.id === q.id)?.correct ?? []]),
  );
  await ctx.as('employee', (s) => submitAttempt(s, { attemptId: started.attemptId, answers }));
  tally.add('attempts');
  // And reads the induction's first item, so its progress shows.
  const induction = (await trainingIds(ctx)).get('Site safety induction');
  if (!induction) return;
  const course = await ctx.as('employee', (s) => courseView(s, induction));
  const first = course.items[0];
  if (first && !first.done) await ctx.as('employee', (s) => markItemDone(s, first.id));
}

/** The login a person signs in with, when it is a demo sign-in the story may act as. */
async function loginOf(ctx: StoryContext, person: PersonRef): Promise<string | null> {
  for (const key of ['employee', 'manager', 'interviewer', 'payroll', 'director']) {
    if (person.userId && (await ctx.hasUser(key)) && (await ctx.userId(key)) === person.userId) {
      return key;
    }
  }
  return null;
}

async function record(
  ctx: StoryContext,
  personId: string,
  typeId: string,
  dates: { issuedOn: string; expiresOn: string },
  by: string,
): Promise<string> {
  const { id } = await ctx.as(by, (s) =>
    proposeCertification(s, {
      personId,
      certificationTypeId: typeId,
      issuer: 'Demo Safety Institute',
      certificateNumber: `DEMO-${personId.slice(0, 6).toUpperCase()}`,
      ...dates,
    }),
  );
  await ctx.as(by, (s) =>
    storeCertificateFile(s, id, {
      fileName: 'certificate.pdf',
      mediaType: 'application/pdf',
      bytes: PDF,
    }),
  );
  return id;
}

async function certificates(ctx: StoryContext, tally: Tally): Promise<void> {
  ctx.clock.pin(ctx.clock.now);
  const types = await ctx.as(HR, listCertificationTypes);
  const typeId = (name: string) => types.find((t) => t.name === name)?.id;
  const has = async (personId: string, type: string) =>
    (
      await ctx.db
        .select({ id: learningPersonCertifications.id })
        .from(learningPersonCertifications)
        .where(
          and(
            eq(learningPersonCertifications.personId, personId),
            eq(learningPersonCertifications.certificationTypeId, type),
          ),
        )
    ).length > 0;

  for (const cert of CERTIFICATES) {
    const person = await personBySeat(ctx, cert.seat);
    const type = typeId(cert.type);
    if (!person || !type || (await has(person.personId, type))) continue;
    const expiresOn = addDays(ctx.today, cert.expires);
    const own = await loginOf(ctx, person);
    // The person records their own where they sign in; HR records it for the others.
    const by = own ?? HR;
    const id = await record(
      ctx,
      person.personId,
      type,
      { issuedOn: addDays(expiresOn, -1095), expiresOn },
      by,
    );
    // What HR recorded for someone counts once filed; what the person recorded, HR confirms.
    if (own) {
      await ctx.as(HR, (s) =>
        decideRecord(s, { kind: 'certification', id, confirm: true, note: '' }),
      );
    }
    tally.add('certificates');
  }

  const fire = typeId('Fire warden');
  if (fire) await everyoneCertified(ctx, tally, fire);

  // One waiting for the manager or HR to confirm.
  const sameer = await personBySeat(ctx, 'POS-0005');
  const firstAid = typeId('First aid at work');
  if (sameer && firstAid && (await ctx.hasUser('employee'))) {
    if (!(await has(sameer.personId, firstAid))) {
      await record(
        ctx,
        sameer.personId,
        firstAid,
        { issuedOn: addDays(ctx.today, -15), expiresOn: addDays(ctx.today, 1080) },
        'employee',
      );
      tally.add('certificates');
    }
  }
}

/** Everyone holding a seat today (those serving notice included), with their department. */
async function seatedToday(ctx: StoryContext) {
  const rows = await ctx.db
    .select({ personId: people.id, userId: people.userId, department: departments.code })
    .from(employments)
    .innerJoin(people, eq(people.id, employments.personId))
    .innerJoin(positionVersions, eq(positionVersions.positionId, employments.positionId))
    .innerJoin(departments, eq(departments.id, positionVersions.departmentId))
    .where(
      and(
        eq(employments.orgId, ctx.orgId),
        lte(employments.startDate, ctx.today),
        or(isNull(employments.endDate), gte(employments.endDate, ctx.today)),
        lte(positionVersions.effectiveFrom, ctx.today),
        or(isNull(positionVersions.effectiveTo), gte(positionVersions.effectiveTo, ctx.today)),
      ),
    );
  return [...new Map(rows.map((row) => [row.personId, row])).values()];
}

/**
 * Everyone without a certificate gets a fire warden one, far from running out, so nobody's record
 * reads as empty. A seat that asks for a height certificate still shows it missing.
 */
async function everyoneCertified(ctx: StoryContext, tally: Tally, typeId: string): Promise<void> {
  const seated = await seatedToday(ctx);
  const have = new Set(
    (
      await ctx.db
        .select({ personId: learningPersonCertifications.personId })
        .from(learningPersonCertifications)
        .where(eq(learningPersonCertifications.orgId, ctx.orgId))
    ).map((r) => r.personId),
  );
  const hrUser = await ctx.userId(HR);
  for (const person of seated) {
    if (have.has(person.personId)) continue;
    const id = await record(
      ctx,
      person.personId,
      typeId,
      { issuedOn: addDays(ctx.today, -100), expiresOn: addDays(ctx.today, 630) },
      HR,
    );
    // HR's own waits for a second HR person; everyone else's counts once filed.
    if (person.userId === hrUser) {
      await ctx.as(HR_CHECKER, (s) =>
        decideRecord(s, { kind: 'certification', id, confirm: true, note: '' }),
      );
    }
    tally.add('certificates');
  }
}

async function skills(ctx: StoryContext, tally: Tally): Promise<void> {
  ctx.clock.pin(ctx.clock.now);
  const catalogue = await ctx.as(HR, listSkills);
  const skillId = (name: string) => catalogue.find((x) => x.name === name)?.id;
  const seated = await seatedToday(ctx);
  const existing = await ctx.db
    .select({ personId: learningPersonSkills.personId })
    .from(learningPersonSkills)
    .where(
      and(
        eq(learningPersonSkills.orgId, ctx.orgId),
        inArray(
          learningPersonSkills.personId,
          seated.map((p) => p.personId),
        ),
      ),
    );
  const done = new Set(existing.map((r) => r.personId));
  const hrUser = await ctx.userId(HR);
  for (const [i, person] of seated.entries()) {
    const id = skillId(SKILL_OF[person.department] ?? OTHER_SKILL);
    if (done.has(person.personId) || !id) continue;
    done.add(person.personId);
    const made = await ctx.as(HR, (s) =>
      proposeSkill(s, { personId: person.personId, skillId: id, level: (i % 3) + 1, note: '' }),
    );
    // HR's own is the one that waits: a second HR person confirms it.
    if (person.userId === hrUser) {
      await ctx.as(HR_CHECKER, (s) =>
        decideRecord(s, { kind: 'skill', id: made.id, confirm: true, note: '' }),
      );
    }
    tally.add('skills');
  }

  const sameer = await personBySeat(ctx, 'POS-0005');
  const design = skillId('Solar plant design (PVsyst)');
  if (sameer && design && (await ctx.hasUser('employee'))) {
    const [waiting] = await ctx.db
      .select({ id: learningPersonSkills.id })
      .from(learningPersonSkills)
      .where(
        and(
          eq(learningPersonSkills.personId, sameer.personId),
          eq(learningPersonSkills.skillId, design),
        ),
      );
    if (!waiting) {
      await ctx.as('employee', (s) =>
        proposeSkill(s, {
          personId: sameer.personId,
          skillId: design,
          level: 2,
          note: 'Used on the last two rooftop designs.',
        }),
      );
      tally.add('skills');
    }
  }

  if ((await ctx.as(HR, listRequirements)).length > 0) return;
  const height = (await ctx.as(HR, listCertificationTypes)).find(
    (t) => t.name === 'Working at height',
  )?.id;
  const seats = await ctx.db
    .select({ id: positions.id, code: positions.code })
    .from(positions)
    .where(and(eq(positions.orgId, ctx.orgId), inArray(positions.code, NEEDS_HEIGHT)));
  const cad = skillId('AutoCAD drafting');
  for (const seat of seats) {
    await ctx.as(HR, async (s) => {
      if (height) {
        await addRequirement(s, {
          positionId: seat.id,
          certificationTypeId: height,
          skillId: null,
          minLevel: null,
          effectiveFrom: ctx.today,
        });
      }
      if (cad && seat.code !== 'POS-0012') {
        await addRequirement(s, {
          positionId: seat.id,
          certificationTypeId: null,
          skillId: cad,
          minLevel: 3,
          effectiveFrom: ctx.today,
        });
      }
    });
    tally.add('seat requirements');
  }
}

async function plan(ctx: StoryContext, tally: Tally): Promise<void> {
  const name = 'First year of a design engineer';
  if ((await ctx.as(HR, listPlans)).some((p) => p.name === name)) return;
  const ids = await trainingIds(ctx);
  const seats = await ctx.db
    .select({ id: positions.id })
    .from(positions)
    .where(
      and(
        eq(positions.orgId, ctx.orgId),
        inArray(positions.code, ['POS-0005', 'POS-0006', 'POS-0007']),
      ),
    );
  const trainingIdsOfPlan = [
    'Site safety induction',
    'Electrical safety on DC and AC sides',
    'Working at height refresher',
  ]
    .map((n) => ids.get(n))
    .filter((v): v is string => Boolean(v));
  if (seats.length === 0 || trainingIdsOfPlan.length === 0) return;
  await ctx.as(HR, (s) =>
    savePlan(s, {
      name,
      gradeIds: [],
      positionIds: seats.map((x) => x.id),
      trainingIds: trainingIdsOfPlan,
      active: true,
    }),
  );
  tally.add('plans');
}
