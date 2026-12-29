import { readFileSync } from 'node:fs';
import { businessDate, findOrgIdBySlug, getEnv, loadActor, withScope } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import {
  addDays,
  addRequirement,
  assignTraining,
  listCertificationTypes,
  listSkills,
  nominate,
  proposeSkill,
  saveAssessment,
  saveCourseItem,
  saveQuestion,
  saveRule,
  saveSession,
  saveTraining,
  setLearningClockOverride,
  syncAssignments,
} from '@solarhr/module-learning';
import { createTeamFixture, removeTeamFixture } from '@solarhr/module-learning/testing';
import { IDS_FILE, PEOPLE, PREFIX, STORY, SUFFIX, type Ids } from './env';

/*
 * Database access for the learning browser tests only (the e2e database, never production). The
 * team sits under a legal entity and seats of its own, the trainings carry the suffix, and removal
 * finds exactly those. The story is made through the module's own services.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeLearningDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}

export const readIds = (): Ids => JSON.parse(readFileSync(IDS_FILE, 'utf8')) as Ids;

/** Removes everything an earlier run made, children first, as the owner with triggers off. */
export async function removeLearningData(): Promise<void> {
  const org = await orgId();
  const { pool, db } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const mine = `select e.person_id from employments e
       where e.position_id in (select id from positions where org_id = $1 and code like $2)`;
    const seats = [org, `${PREFIX}-%`];
    const trainings = `select id from learning_trainings where org_id = $1 and name like $2`;
    const named = [org, `% ${SUFFIX}`];
    const certifications = `select id from learning_person_certifications where person_id in (${mine})`;
    const documents = `select id from documents where org_id = $1
       and owner_entity_type = 'learning.certification' and owner_entity_id in (${certifications})`;
    await c.query(`delete from document_versions where document_id in (${documents})`, seats);
    await c.query(`delete from documents where id in (${documents})`, seats);
    await c.query(
      `delete from learning_reminders where subject_id in (${certifications})
         or subject_id in (select id from learning_assignments where person_id in (${mine}))`,
      seats,
    );
    for (const table of [
      'learning_item_progress',
      'learning_feedback',
      'learning_nominations',
      'learning_attempts',
      'learning_assignments',
      'learning_person_skills',
      'learning_person_certifications',
    ]) {
      await c.query(`delete from ${table} where person_id in (${mine})`, seats);
    }
    await c.query(
      `delete from learning_requirements where position_id in
         (select id from positions where org_id = $1 and code like $2)`,
      seats,
    );
    await c.query(
      `delete from learning_question_keys where question_id in
         (select q.id from learning_questions q join learning_assessments a on a.id = q.assessment_id
           where a.training_id in (${trainings}))`,
      named,
    );
    await c.query(
      `delete from learning_questions where assessment_id in
         (select id from learning_assessments where training_id in (${trainings}))`,
      named,
    );
    for (const table of [
      'learning_assessments',
      'learning_course_items',
      'learning_sessions',
      'learning_rules',
    ]) {
      await c.query(`delete from ${table} where training_id in (${trainings})`, named);
    }
    await c.query(`delete from learning_trainings where id in (${trainings})`, named);
    const users = `select id from users where org_id = $1 and name like $2`;
    await c.query(`delete from notification_deliveries where user_id in (${users})`, named);
    await c.query(`delete from notifications where user_id in (${users})`, named);
    await c.query(
      `delete from role_assignments where org_id = $1 and user_id in (${users})`,
      named,
    );
    await c.query(
      `update people set user_id = null where org_id = $1 and full_name like $2`,
      named,
    );
    await c.query(`update users set status = 'disabled' where org_id = $1 and name like $2`, named);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  await removeTeamFixture(db, org, PREFIX);
}

/**
 * The story: a team, a rule that asks its technicians for height checks (done in a session), a
 * training with a link and an assessment assigned to two of them, a session today for each of the
 * two, a training each of the two was given only after its session, a certificate the second one's seat asks for, and a confirmed skill.
 */
export async function createLearningStory(logins: {
  lead: string;
  asha: string;
  bala: string;
  hr: string;
}): Promise<Ids> {
  const org = await orgId();
  const { db, pool } = database();
  const team = await createTeamFixture(db, org, { prefix: PREFIX, joinerStart: '2020-01-01' });
  for (const [key, id] of Object.entries(team.persons)) {
    await pool.query(`update people set full_name = $2 where id = $1`, [
      id,
      PEOPLE[key as keyof typeof PEOPLE],
    ]);
  }
  for (const key of ['lead', 'asha', 'bala'] as const) {
    await pool.query(`update people set user_id = $2 where id = $1`, [
      team.persons[key],
      logins[key],
    ]);
  }

  const today = businessDate('Asia/Kolkata');
  // The story was set up yesterday, so today's sessions could still be booked.
  setLearningClockOverride(() => new Date(`${addDays(today, -1)}T10:00:00+05:30`));
  const hr = await loadActor(db, { orgId: org, userId: logins.hr });
  const [grade] = (
    await pool.query<{ id: string }>(`select id from grades where org_id = $1 and code = 'L7'`, [
      org,
    ])
  ).rows;

  const made = await withScope(db, hr, async (s) => {
    const training = (name: string) =>
      saveTraining(s, { name, category: 'safety', description: 'For the crew.', active: true });
    const heightChecks = await training(STORY.heightChecks);
    const ladder = await training(STORY.ladder);
    await saveRule(s, {
      name: STORY.rule,
      trainingId: heightChecks.id,
      gradeIds: [grade!.id],
      departmentIds: [],
      positionIds: [],
      locationIds: [],
      legalEntityIds: [team.entityId],
      joinersOnly: false,
      dueDays: 30,
      joinerDueDays: null,
      repeatMonths: 12,
      effectiveFrom: addDays(today, -1),
    });
    await syncAssignments(s);
    await assignTraining(s, {
      personIds: [team.persons.asha, team.persons.bala],
      trainingId: ladder.id,
      dueOn: addDays(today, 20),
    });
    await saveCourseItem(s, {
      trainingId: ladder.id,
      kind: 'link',
      title: STORY.item,
      url: 'https://example.com/ladder-checklist',
      sortOrder: 0,
    });
    await saveAssessment(s, {
      trainingId: ladder.id,
      passPercent: 100,
      attemptsAllowed: 3,
      active: true,
    });
    await saveQuestion(s, {
      trainingId: ladder.id,
      text: STORY.question1,
      options: [STORY.right1, STORY.wrong1],
      correct: [0],
      sortOrder: 0,
      active: true,
    });
    await saveQuestion(s, {
      trainingId: ladder.id,
      text: STORY.question2,
      options: [STORY.right2a, STORY.wrong2, STORY.right2b],
      correct: [0, 2],
      sortOrder: 1,
      active: true,
    });
    const session = async (personId: string) => {
      const row = await saveSession(s, {
        trainingId: heightChecks.id,
        mode: 'classroom',
        startsLocal: `${today}T00:05`,
        endsLocal: `${today}T00:35`,
        trainerPersonId: team.persons.lead,
        trainerName: '',
        place: STORY.place,
        link: '',
        seats: 3,
      });
      await nominate(s, { sessionId: row.id, personIds: [personId] });
      return row.id;
    };
    const sessions = {
      asha: await session(team.persons.asha),
      bala: await session(team.persons.bala),
    };
    // Held before the training was given: booked and dated as of earlier days.
    const gate = await training(STORY.gate);
    const before = async (personId: string) => {
      setLearningClockOverride(() => new Date(`${addDays(today, -3)}T10:00:00+05:30`));
      const row = await saveSession(s, {
        trainingId: gate.id,
        mode: 'classroom',
        startsLocal: `${addDays(today, -2)}T09:00`,
        endsLocal: `${addDays(today, -2)}T10:00`,
        trainerPersonId: team.persons.lead,
        trainerName: '',
        place: STORY.place,
        link: '',
        seats: 3,
      });
      await nominate(s, { sessionId: row.id, personIds: [personId] });
      setLearningClockOverride(() => new Date(`${addDays(today, -1)}T10:00:00+05:30`));
      return row.id;
    };
    const held = {
      asha: await before(team.persons.asha),
      bala: await before(team.persons.bala),
    };
    await assignTraining(s, {
      personIds: [team.persons.asha, team.persons.bala],
      trainingId: gate.id,
      dueOn: addDays(today, 25),
    });
    const height = (await listCertificationTypes(s)).find((x) => x.name === 'Working at height')!;
    await addRequirement(s, {
      positionId: team.seats.dev,
      certificationTypeId: height.id,
      skillId: null,
      minLevel: null,
      effectiveFrom: addDays(today, -1),
    });
    await addRequirement(s, {
      positionId: team.seats.asha,
      certificationTypeId: height.id,
      skillId: null,
      minLevel: null,
      effectiveFrom: addDays(today, -1),
    });
    const [skill] = await listSkills(s);
    await proposeSkill(s, {
      personId: team.persons.asha,
      skillId: skill!.id,
      level: 2,
      note: '',
    });
    return { heightChecks: heightChecks.id, ladder: ladder.id, sessions, held };
  });
  setLearningClockOverride(null);

  return {
    persons: {
      lead: team.persons.lead,
      asha: team.persons.asha,
      bala: team.persons.bala,
      dev: team.persons.dev,
    },
    trainings: { heightChecks: made.heightChecks, ladder: made.ladder },
    sessions: made.sessions,
    held: made.held,
  };
}

export { SUFFIX };
