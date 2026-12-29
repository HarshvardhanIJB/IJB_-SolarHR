import { readFileSync } from 'node:fs';
import {
  findOrgIdBySlug,
  getEnv,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import { createSurvey, publishSurvey, submitSurvey } from '@solarhr/module-engagement';
import { createCrew } from '@solarhr/module-engagement/testing';
import { createOrgStaff } from '../org/db';
import { ENGAGE_IDS_FILE, LANES, SUFFIX, prefixOf, surveyTitle, type Ids, type Lane } from './env';

/*
 * Database access for these browser tests only (the e2e database). Everything they add is found
 * again by the prefixes of the two departments and the suffix of the titles, and removed by the
 * teardown so no other package's screens or pictures meet it.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closeEngagementDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
const orgId = () => findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
  withScope(database().db, actor, work);

export const readIds = (): Ids => JSON.parse(readFileSync(ENGAGE_IDS_FILE, 'utf8')) as Ids;

/** Today in India, and a week later. */
function week(): [string, string] {
  const day = (at: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(at);
  return [day(Date.now()), day(Date.now() + 7 * 86_400_000)];
}

/** Points a seat holder's record at a login made for a browser. */
export async function giveLogin(personName: string, userId: string): Promise<void> {
  await database().pool.query(
    'update people set user_id = $1 where org_id = $2 and full_name = $3',
    [userId, await orgId(), personName],
  );
}

/**
 * One department of six per lane, and an open anonymous survey of it that five of the six have
 * answered: the sixth is the person who answers in the browser.
 */
export async function createLane(lane: Lane, hrUserId: string): Promise<Ids[Lane]> {
  const org = await orgId();
  const { db, pool, close, ping } = database();
  const id = async (key: string) => {
    const [row] = (
      await pool.query<{ id: string }>('select id from roles where org_id = $1 and key = $2', [
        org,
        key.replace('role:', ''),
      ])
    ).rows;
    return row!.id;
  };
  const roleIds = new Map([['role:employee', await id('role:employee')]]);
  const crew = await createCrew(
    { client: { db, pool, close, ping }, orgId: org, id: (name) => roleIds.get(name)! },
    prefixOf(lane),
    { site: ['L7', 'L7', 'L7', 'L7', 'L7', 'L7'] },
    async ({ name, personId }) => {
      const staff = await createOrgStaff(name, ['employee']);
      await pool.query('update people set user_id = $1 where id = $2', [staff.id, personId]);
      return actorOf(staff.id);
    },
  );
  const members = crew.members.site!;
  const hr = await actorOf(hrUserId);
  const [opensOn, closesOn] = week();
  const departmentId = crew.departments.site!;
  const { id: surveyId } = await as(hr, (s) =>
    createSurvey(s, {
      title: surveyTitle(lane),
      intro: 'Three questions about the site.',
      anonymous: true,
      groupAttributes: ['department'],
      audience: {
        departmentIds: [departmentId],
        locationIds: [],
        gradeIds: [],
        legalEntityIds: [],
      },
      questions: [
        { id: 'month', kind: 'scale', prompt: 'How has your month been?' },
        {
          id: 'help',
          kind: 'single',
          prompt: 'What would help most?',
          options: ['Better tools', 'More training'],
        },
        { id: 'why', kind: 'text', prompt: 'Anything else?', required: false },
      ],
      opensOn,
      closesOn,
    }),
  );
  await as(hr, (s) => publishSurvey(s, surveyId));
  for (const person of members.slice(1)) {
    await as(person.actor, (s) =>
      submitSurvey(s, { surveyId, answers: { month: 4, help: 0, why: 'Water at the far gate.' } }),
    );
  }
  return { surveyId, departmentId, colleagueId: members[1]!.personId };
}

/**
 * Removes what these tests made, in dependency order, with the history guards switched off for this
 * one transaction as the other groups' removers do. Logins keep their accounts but hold no role.
 */
export async function removeEngagementData(): Promise<void> {
  const org = await orgId();
  const c = await database().pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const ids = async (text: string, params: unknown[]) =>
      (await c.query<{ id: string }>(text, params)).rows.map((r) => r.id);
    const seats = await ids(`select id from positions where org_id = $1 and code like any($2)`, [
      org,
      LANES.map((l) => `${prefixOf(l)}-%`),
    ]);
    const persons = await ids(
      `select person_id as id from employments where position_id = any($1::uuid[])`,
      [seats],
    );
    const surveys = await ids(
      `select id from engagement_surveys where org_id = $1 and title like $2`,
      [org, `%${SUFFIX}`],
    );
    const announcements = await ids(
      `select id from engagement_announcements where org_id = $1 and title like $2`,
      [org, `%${SUFFIX}`],
    );
    for (const table of [
      'engagement_survey_responses',
      'engagement_survey_participations',
      'engagement_survey_named_responses',
    ]) {
      await c.query(`delete from ${table} where survey_id = any($1::uuid[])`, [surveys]);
    }
    await c.query(`delete from engagement_surveys where id = any($1::uuid[])`, [surveys]);
    await c.query(
      `delete from engagement_announcement_reads where announcement_id = any($1::uuid[])`,
      [announcements],
    );
    await c.query(`delete from engagement_announcements where id = any($1::uuid[])`, [
      announcements,
    ]);
    await c.query(
      `delete from engagement_kudos where from_person_id = any($1::uuid[]) or to_person_id = any($1::uuid[])`,
      [persons],
    );
    await c.query(
      `delete from role_assignments where user_id in
         (select user_id from people where id = any($1::uuid[]) and user_id is not null)`,
      [persons],
    );
    await c.query(
      `delete from role_assignments where user_id in
         (select id from users where name like $1)`,
      [`%${SUFFIX}`],
    );
    await c.query(`delete from employments where person_id = any($1::uuid[])`, [persons]);
    await c.query(`delete from people where id = any($1::uuid[])`, [persons]);
    await c.query(`delete from position_versions where position_id = any($1::uuid[])`, [seats]);
    await c.query(`delete from positions where id = any($1::uuid[])`, [seats]);
    await c.query(`delete from departments where org_id = $1 and code like any($2)`, [
      org,
      LANES.map((l) => `${prefixOf(l)}-%`),
    ]);
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
}
