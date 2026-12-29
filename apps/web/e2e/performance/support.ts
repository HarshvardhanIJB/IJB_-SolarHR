import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findOrgIdBySlug, getEnv, loadActor, withScope, type Actor } from '@solarhr/core';
import { createTestClient } from '@solarhr/db/testing';
import {
  addNote,
  adjustRating,
  checkIn,
  createCycle,
  createGoal,
  createOneOnOne,
  decidePeer,
  excludePerson,
  giveFeedback,
  nominatePeer,
  openCycle,
  peerRequests,
  saveManagerReview,
  savePeerFeedback,
  saveSelfReview,
  setPerformanceClockOverride,
  startCalibration,
  type ReviewView,
} from '@solarhr/module-performance';
import { createTeamFixture, removeTeamFixture } from '@solarhr/module-performance/testing';
import { pinClockFile, restoreClockFile } from '../shared/clock-files';
import {
  ANNUAL_DATES,
  CYCLE_NAMES,
  GOAL_TITLES,
  NOW,
  PERFORMANCE_CLOCK_FILE,
  PERF_CLOCKS_DIR,
  PERF_IDS_FILE,
  PREFIX,
  STORY,
  SUFFIX,
  TEAM_KEYS,
  type TeamKey,
} from './env';

/*
 * Database access for the goals, reviews and feedback browser tests only (the e2e database, never
 * production). Everything this package creates sits under a prefix of its own (the legal entity
 * `WPP`, its seats `WPP-…`, people and logins named `… Demo-Perf`, cycles and goals whose names end
 * in the same suffix) and is found again by that, so removing it never touches another package's
 * rows. The team and the story are made through the module's own services, by the people of the
 * story, with the module's clock moved from day to day; the server reads its clock from a file.
 */

let client: ReturnType<typeof createTestClient> | undefined;
function database() {
  client ??= createTestClient(getEnv().DATABASE_URL, { max: 3 });
  return client;
}
export async function closePerformanceDb(): Promise<void> {
  await client?.close();
  client = undefined;
}
async function orgId(): Promise<string> {
  return findOrgIdBySlug(database().db, getEnv().AUTH_ORG_SLUG);
}
export const actorOf = async (userId: string): Promise<Actor> =>
  loadActor(database().db, { orgId: await orgId(), userId });
const as = <R>(actor: Actor, work: Parameters<typeof withScope<R>>[2]) =>
  withScope(database().db, actor, work);
export const sql = <R = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  database()
    .pool.query(text, params)
    .then((r) => r.rows as R[]);

/** An instant on an India date (10:00 unless told otherwise). */
const at = (date: string, hhmm = '10:00') => new Date(`${date}T${hhmm}:00+05:30`);
let current = new Date(NOW);
/** Moves the module's clock in this process (the services of the story read it). */
function setNow(date: Date): void {
  current = date;
  setPerformanceClockOverride(() => current);
}
setNow(new Date(NOW));

/** Fixes the server's clock on the story's instant, remembering what the file held. */
export function pinServerClock(): void {
  pinClockFile(PERFORMANCE_CLOCK_FILE, PERF_CLOCKS_DIR, NOW);
}

/** Puts the clock file back exactly as found (removed when there was none). */
export function restoreServerClock(): void {
  restoreClockFile(PERFORMANCE_CLOCK_FILE, PERF_CLOCKS_DIR);
}

/** Permissions of the starter roles, the goal-change workflow and the demo company goals (other packages' tests can reset the rules). Idempotent. */
export function restoreSeeds(): void {
  execFileSync('pnpm', ['--filter', '@solarhr/module-performance', 'seed'], {
    cwd: join(import.meta.dirname, '../../../..'),
    env: { ...process.env },
    stdio: 'pipe',
  });
}

/** The logins of the story, by who they are. */
export interface StoryLogins {
  director: string;
  head: string;
  lead: string;
  asha: string;
  bala: string;
  chetan: string;
  dev: string;
  hr: string;
  hrExec: string;
}

/** What the screens and the story refer to. */
export interface StoryIds {
  entityId: string;
  departmentId: string;
  persons: Record<TeamKey, string>;
  logins: StoryLogins;
  cycles: { annual: string; half: string };
  /** The review of each person in each cycle (the director's is excluded from both). */
  reviews: { annual: Record<TeamKey, string>; half: Record<TeamKey, string> };
  goals: { company: string; department: string; ashaA: string; ashaB: string; balaA: string };
  /** The nominations of the half-year cycle: two of Asha's wait for her manager. */
  nominations: { ashaBala: string; ashaDev: string; chetanBala: string };
  meeting: string;
}

/**
 * Removes everything an earlier run made, in dependency order, and only that: the performance rows of
 * this package's cycles, goals, people and logins, then the team's seats, people and legal entity. The
 * history guards (append-only tables) are switched off for this one transaction, as the other groups'
 * removers do. The logins keep their accounts but hold no role.
 */
export async function removePerformanceData(): Promise<void> {
  const org = await orgId();
  const { pool } = database();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    const ids = async (text: string, params: unknown[]) =>
      (await c.query<{ id: string }>(text, params)).rows.map((r) => r.id);
    const mine = await ids(
      `select e.person_id as id from employments e
        where e.position_id in (select id from positions where org_id = $1 and code like $2)`,
      [org, `${PREFIX}-%`],
    );
    const cycles = await ids(
      `select id from performance_cycles where org_id = $1 and name like $2`,
      [org, `% ${SUFFIX}`],
    );
    const reviews = await ids(
      `select id from performance_reviews where cycle_id = any($1::uuid[])`,
      [cycles],
    );
    const goals = await ids(
      `select id from performance_goals
        where org_id = $1 and (cycle_id = any($2::uuid[]) or owner_person_id = any($3::uuid[]) or title like $4)`,
      [org, cycles, mine, `% ${SUFFIX}`],
    );
    const changes = await ids(
      `select id from performance_goal_changes where goal_id = any($1::uuid[])`,
      [goals],
    );
    const requests = await ids(
      `select id from approval_requests where entity_type = 'performance.goal_change' and entity_id = any($1::uuid[])`,
      [changes],
    );
    for (const table of ['approval_actions', 'approval_assignments', 'approval_request_steps']) {
      await c.query(`delete from ${table} where request_id = any($1::uuid[])`, [requests]);
    }
    await c.query(`delete from approval_requests where id = any($1::uuid[])`, [requests]);
    await c.query(`delete from performance_goal_changes where id = any($1::uuid[])`, [changes]);
    await c.query(`delete from performance_goal_checkins where goal_id = any($1::uuid[])`, [goals]);
    await c.query(`delete from performance_goals where id = any($1::uuid[])`, [goals]);
    for (const table of [
      'performance_amendments',
      'performance_calibrations',
      'performance_peer_nominations',
      'performance_review_inputs',
    ]) {
      await c.query(`delete from ${table} where review_id = any($1::uuid[])`, [reviews]);
    }
    await c.query(`delete from performance_reviews where id = any($1::uuid[])`, [reviews]);
    await c.query(`delete from performance_templates where cycle_id = any($1::uuid[])`, [cycles]);
    await c.query(`delete from performance_cycles where id = any($1::uuid[])`, [cycles]);
    await c.query(
      `delete from performance_feedback where from_person_id = any($1::uuid[]) or to_person_id = any($1::uuid[])`,
      [mine],
    );
    const meetings = await ids(
      `select id from performance_one_on_ones
        where manager_person_id = any($1::uuid[]) or report_person_id = any($1::uuid[])`,
      [mine],
    );
    await c.query(`delete from performance_one_on_one_notes where meeting_id = any($1::uuid[])`, [
      meetings,
    ]);
    await c.query(`delete from performance_one_on_ones where id = any($1::uuid[])`, [meetings]);
    await c.query(
      `delete from notifications where user_id in (select id from users where org_id = $1 and name like $2)`,
      [org, `% ${SUFFIX}`],
    );
    await c.query('commit');
  } catch (error) {
    await c.query('rollback');
    throw error;
  } finally {
    c.release();
  }
  await removeTeamFixture(database().db, org, PREFIX);
  // The logins of earlier runs keep their accounts but hold no role, so they never show up as someone's manager or HR.
  await pool.query(
    `delete from role_assignments where org_id = $1 and user_id in (select id from users where org_id = $1 and name like $2)`,
    [org, `% ${SUFFIX}`],
  );
  await pool.query(`update users set status = 'disabled' where org_id = $1 and name like $2`, [
    org,
    `% ${SUFFIX}`,
  ]);
}

/** The reviews of a cycle by the key of the person reviewed. */
async function reviewsOf(cycleId: string, persons: Record<TeamKey, string>) {
  const rows = await sql<{ id: string; person_id: string }>(
    `select id, person_id from performance_reviews where cycle_id = $1`,
    [cycleId],
  );
  const out = {} as Record<TeamKey, string>;
  for (const row of rows) {
    const key = TEAM_KEYS.find((k) => persons[k] === row.person_id);
    if (key) out[key] = row.id;
  }
  return out;
}

const peerOf = (view: ReviewView, personId: string): string => {
  const found = view.nominations.find((n) => n.peerPersonId === personId);
  if (!found) throw new Error('The nomination was not made.');
  return found.id;
};

/**
 * The story the screens are shot on, made through the services the way the product makes it, by the
 * people of the story: a team of invented people on seats of their own, a company goal, a department
 * goal and personal goals aligned to them with check-ins; an annual cycle taken through self reviews,
 * a peer nominated, approved and answered, the manager reviews of everyone and the move to
 * calibration with one rating changed; a half-year cycle left open with a nomination of Asha's
 * waiting for her manager (and one for Bala to answer); feedback and a 1:1 with notes. The module's
 * clock moves from day to day and ends on Monday 3 May 2027, 10:00 in India.
 */
export async function createPerformanceStory(logins: StoryLogins): Promise<StoryIds> {
  const org = await orgId();
  const { db, pool } = database();
  setNow(at('2026-11-01'));
  const team = await createTeamFixture(db, org, { prefix: PREFIX, joinerStart: '2025-06-01' });
  // The people are renamed to this package's suffix and linked to the story's logins.
  await pool.query(
    `update people set full_name = replace(full_name, 'Demo-Close', $2) where id = any($1::uuid[])`,
    [Object.values(team.persons), SUFFIX],
  );
  for (const key of TEAM_KEYS) {
    await pool.query(`update people set user_id = $1 where id = $2`, [
      logins[key],
      team.persons[key],
    ]);
  }
  const a = {
    director: await actorOf(logins.director),
    head: await actorOf(logins.head),
    lead: await actorOf(logins.lead),
    asha: await actorOf(logins.asha),
    bala: await actorOf(logins.bala),
    chetan: await actorOf(logins.chetan),
    dev: await actorOf(logins.dev),
    hr: await actorOf(logins.hr),
    hrExec: await actorOf(logins.hrExec),
  };
  const actors: Record<TeamKey, Actor> = {
    director: a.director,
    head: a.head,
    lead: a.lead,
    asha: a.asha,
    bala: a.bala,
    chetan: a.chetan,
    dev: a.dev,
  };
  const filter = { departmentIds: [], gradeIds: [], legalEntityIds: [team.entityId] };

  // Goals: the company's, the department's, then the people's own, aligned upwards.
  const dueEnd = ANNUAL_DATES.periodEnd;
  const company = await as(a.hr, (s) =>
    createGoal(s, {
      level: 'company',
      title: GOAL_TITLES.company,
      unit: 'count',
      startValue: 0n,
      targetValue: 100n,
      weight: 30,
      dueDate: dueEnd,
    }),
  );
  const department = await as(a.hr, (s) =>
    createGoal(s, {
      level: 'department',
      title: GOAL_TITLES.department,
      departmentId: team.departmentId,
      parentGoalId: company.id,
      unit: 'percent',
      startValue: 0n,
      targetValue: 100n,
      weight: 40,
      dueDate: dueEnd,
    }),
  );

  // The two cycles, as drafts: the goals belong to the annual one.
  const annual = await as(a.hr, (s) =>
    createCycle(s, {
      name: CYCLE_NAMES.annual,
      ...ANNUAL_DATES,
      reminderDays: 3,
      populationFilter: filter,
    }),
  );
  const half = await as(a.hr, (s) =>
    createCycle(s, {
      name: CYCLE_NAMES.half,
      periodStart: '2026-04-01',
      periodEnd: '2026-09-30',
      cutoffDate: '2026-09-30',
      goalLockDate: '2026-10-31',
      selfDueOn: '2027-05-07',
      peerDueOn: '2027-05-14',
      managerDueOn: '2027-05-21',
      calibrationDueOn: '2027-05-28',
      plannedReleaseOn: '2027-06-04',
      reminderDays: 3,
      populationFilter: filter,
    }),
  );
  const personal = (
    actor: Actor,
    title: string,
    target: bigint,
    weight: number,
  ): Promise<{ id: string }> =>
    as(actor, (s) =>
      createGoal(s, {
        level: 'individual',
        title,
        parentGoalId: department.id,
        cycleId: annual.id,
        unit: 'count',
        startValue: 0n,
        targetValue: target,
        weight,
        dueDate: dueEnd,
      }),
    );
  const ashaA = await personal(a.asha, GOAL_TITLES.ashaA, 12n, 60);
  const ashaB = await personal(a.asha, GOAL_TITLES.ashaB, 2n, 30);
  const balaA = await personal(a.bala, GOAL_TITLES.balaA, 2n, 50);

  // Both cycles open: each person's manager and the population are fixed as of the cut-off date.
  setNow(at('2026-11-02'));
  await as(a.hr, (s) => openCycle(s, annual.id));
  await as(a.hr, (s) => openCycle(s, half.id));
  const annualReviews = await reviewsOf(annual.id, team.persons);
  const halfReviews = await reviewsOf(half.id, team.persons);
  for (const reviews of [annualReviews, halfReviews]) {
    await as(a.hr, (s) =>
      excludePerson(s, reviews.director, 'Board member, reviewed outside the cycle'),
    );
  }

  // Check-ins through the year.
  setNow(at('2026-11-20'));
  await as(a.asha, (s) =>
    checkIn(s, ashaA.id, { value: 3n, confidence: 'on_track', note: 'Three done' }),
  );
  await as(a.asha, (s) =>
    checkIn(s, ashaA.id, {
      value: 6n,
      confidence: 'at_risk',
      note: 'Site 7 waits for the grid connection',
    }),
  );
  await as(a.asha, (s) => checkIn(s, ashaB.id, { value: 1n, confidence: 'on_track' }));
  await as(a.bala, (s) => checkIn(s, balaA.id, { value: 1n, confidence: 'on_track' }));

  // Annual cycle: every active person writes and submits a self review.
  setNow(at('2027-03-20'));
  const selfKeys = ['head', 'lead', 'asha', 'bala', 'chetan', 'dev'] as const;
  for (const key of selfKeys) {
    await as(actors[key], (s) =>
      saveSelfReview(
        s,
        annualReviews[key],
        {
          answers: {
            self_achievements: STORY.selfAchievements[key],
            self_growth: STORY.selfGrowth,
          },
        },
        true,
      ),
    );
  }

  // Peers: Asha names Bala and Dev, her manager approves one and declines the other with a reason,
  // and Bala writes his feedback.
  setNow(at('2027-04-02'));
  await as(a.asha, (s) => nominatePeer(s, annualReviews.asha, team.persons.bala));
  const named = await as(a.asha, (s) => nominatePeer(s, annualReviews.asha, team.persons.dev));
  await as(a.lead, (s) => decidePeer(s, peerOf(named, team.persons.bala), 'approved', null));
  await as(a.lead, (s) =>
    decidePeer(s, peerOf(named, team.persons.dev), 'declined', STORY.declineReason),
  );
  const asked = await as(a.bala, (s) => peerRequests(s));
  const forAsha = asked.find((r) => r.cycleName === CYCLE_NAMES.annual);
  if (!forAsha) throw new Error('Bala was not asked for feedback.');
  await as(a.bala, (s) =>
    savePeerFeedback(
      s,
      forAsha.nominationId,
      { answers: { peer_strengths: STORY.peerStrengths } },
      true,
    ),
  );
  // Two more peers: three answers is what lets Asha read them once the cycle is released.
  const more = await as(a.asha, (s) => nominatePeer(s, annualReviews.asha, team.persons.chetan));
  await as(a.lead, (s) => decidePeer(s, peerOf(more, team.persons.chetan), 'approved', null));
  const moreStill = await as(a.asha, (s) => nominatePeer(s, annualReviews.asha, team.persons.head));
  await as(a.lead, (s) => decidePeer(s, peerOf(moreStill, team.persons.head), 'approved', null));
  for (const [key, text] of [
    ['chetan', STORY.morePeerStrengths.chetan],
    ['head', STORY.morePeerStrengths.head],
  ] as const) {
    const request = (await as(actors[key], (s) => peerRequests(s))).find(
      (r) => r.cycleName === CYCLE_NAMES.annual && r.status === 'todo',
    );
    if (!request) throw new Error('The peer was not asked for feedback.');
    await as(actors[key], (s) =>
      savePeerFeedback(s, request.nominationId, { answers: { peer_strengths: text } }, true),
    );
  }

  // Managers write their reviews; the director's own review is not in the cycle.
  setNow(at('2027-04-20'));
  const rate = (actor: Actor, key: Exclude<TeamKey, 'director'>, rating: number) =>
    as(actor, (s) =>
      saveManagerReview(
        s,
        annualReviews[key],
        { answers: { manager_summary: STORY.managerSummary[key] }, rating },
        true,
      ),
    );
  await rate(a.lead, 'asha', 4);
  await rate(a.lead, 'bala', 3);
  await rate(a.lead, 'chetan', 5);
  await rate(a.head, 'dev', 3);
  await rate(a.head, 'lead', 4);
  await rate(a.director, 'head', 3);

  // HR moves the cycle to calibration and changes one rating, with a reason.
  setNow(at('2027-04-26'));
  await as(a.hrExec, (s) => startCalibration(s, annual.id));
  setNow(new Date(NOW));
  await as(a.hr, (s) => adjustRating(s, annualReviews.asha, 3, STORY.calibrationReason));

  // The half-year cycle stays open: Chetan asks Bala (approved), Asha asks Bala and Dev (waiting).
  const chetanAsks = await as(a.chetan, (s) =>
    nominatePeer(s, halfReviews.chetan, team.persons.bala),
  );
  await as(a.lead, (s) => decidePeer(s, peerOf(chetanAsks, team.persons.bala), 'approved', null));
  await as(a.asha, (s) => nominatePeer(s, halfReviews.asha, team.persons.bala));
  const ashaAsks = await as(a.asha, (s) => nominatePeer(s, halfReviews.asha, team.persons.dev));

  // Feedback through the year and a 1:1 with a shared and two private notes.
  await as(a.asha, (s) =>
    giveFeedback(s, {
      toPersonId: team.persons.bala,
      kind: 'praise',
      body: STORY.praise,
      shareWithManager: false,
    }),
  );
  await as(a.asha, (s) =>
    giveFeedback(s, {
      toPersonId: team.persons.chetan,
      kind: 'suggestion',
      body: STORY.suggestion,
      shareWithManager: true,
    }),
  );
  await as(a.bala, (s) =>
    giveFeedback(s, {
      toPersonId: team.persons.asha,
      kind: 'praise',
      body: STORY.kindWords,
      shareWithManager: false,
    }),
  );
  const meeting = await as(a.lead, (s) =>
    createOneOnOne(s, {
      reportPersonId: team.persons.asha,
      heldOn: '2027-04-28',
      topic: STORY.meetingTopic,
    }),
  );
  await as(a.lead, (s) => addNote(s, meeting.id, 'shared', STORY.sharedNote));
  await as(a.lead, (s) => addNote(s, meeting.id, 'private', STORY.privateNote));
  await as(a.asha, (s) => addNote(s, meeting.id, 'private', STORY.ownNote));

  setNow(new Date(NOW));
  return {
    entityId: team.entityId,
    departmentId: team.departmentId,
    persons: team.persons,
    logins,
    cycles: { annual: annual.id, half: half.id },
    reviews: { annual: annualReviews, half: halfReviews },
    goals: {
      company: company.id,
      department: department.id,
      ashaA: ashaA.id,
      ashaB: ashaB.id,
      balaA: balaA.id,
    },
    nominations: {
      ashaBala: peerOf(ashaAsks, team.persons.bala),
      ashaDev: peerOf(ashaAsks, team.persons.dev),
      chetanBala: peerOf(chetanAsks, team.persons.bala),
    },
    meeting: meeting.id,
  };
}

/**
 * One colleague's feedback on Bala in the annual cycle: too few for Bala to read it. Written straight
 * to the database, after the screens have been shot (no picture shows it) and when the cycle no longer
 * takes nominations.
 */
export async function addLonePeerAnswer(ids: StoryIds): Promise<void> {
  const about = [ids.reviews.annual.bala, ids.persons.dev];
  await sql(
    `insert into performance_peer_nominations
       (org_id, review_id, cycle_id, subject_person_id, peer_person_id, status, decided_at)
     select org_id, id, cycle_id, person_id, $2, 'approved', now()
       from performance_reviews where id = $1`,
    about,
  );
  await sql(
    `insert into performance_review_inputs
       (org_id, review_id, cycle_id, subject_person_id, kind, author_person_id, answers, status, submitted_at)
     select org_id, id, cycle_id, person_id, 'peer', $2, $3::jsonb, 'submitted', now()
       from performance_reviews where id = $1`,
    [...about, JSON.stringify({ peer_strengths: STORY.lonePeerStrengths })],
  );
}

export function readIds(): StoryIds {
  return JSON.parse(readFileSync(PERF_IDS_FILE, 'utf8')) as StoryIds;
}
