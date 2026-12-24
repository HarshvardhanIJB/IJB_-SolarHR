import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from '@solarhr/db/orm';
import {
  auditLog,
  engagementSurveyParticipations,
  engagementSurveyResponses,
  engagementSurveys,
  notifications,
  people,
} from '@solarhr/db';
import { getFieldCipher, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  closeSurvey,
  createSurvey,
  enpsTrend,
  getSettings,
  getSurvey,
  listSurveys,
  mySurveys,
  publishSurvey,
  runEngagementJobs,
  saveSettings,
  setEngagementClockOverride,
  submitSurvey,
  surveyForm,
  surveyResults,
  type SurveyInput,
  type SurveyResults,
} from './index';
import { answerSize, seal, unseal } from './sealed';
import { createCrew, seedEngagementForTest, type Crew, type CrewMember } from './testing';

/*
 * The promise of an anonymous survey, attacked from the database (as the application's role) and
 * from the product (as its administrator): no query joins a person to an answer, and no figure or
 * difference of figures speaks of fewer people than the minimum. Invented people only; the clock is
 * pinned.
 */

const gate = await databaseTestGate();
const clock = new Date('2026-11-10T10:00:00+05:30');

describe.skipIf(!gate.available)('anonymous surveys (database)', () => {
  let t: SeededTestDatabase;
  let crew: Crew;
  let hr: Actor;
  let admin: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);

  const rows = async (s: ScopedSession, query: ReturnType<typeof sql>) =>
    (await s.tx.execute(query)).rows as Record<string, unknown>[];

  /** The database's own words when it refuses, or 'NOT REFUSED'. */
  const refusal = async (work: (s: ScopedSession) => Promise<unknown>): Promise<string> => {
    try {
      await as(hr, work);
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };

  const codeOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      return (error as { code: string }).code;
    }
  };

  const survey = (departments: string[], over: Partial<SurveyInput> = {}): SurveyInput => ({
    title: 'How are things',
    anonymous: true,
    groupAttributes: ['department'],
    audience: {
      departmentIds: departments.map((d) => crew.departments[d]!),
      locationIds: [],
      gradeIds: [],
      legalEntityIds: [],
    },
    questions: [
      { id: 'scale', kind: 'scale', prompt: 'How was your month?' },
      { id: 'nps', kind: 'nps', prompt: 'Would you recommend us?' },
      { id: 'why', kind: 'text', prompt: 'Why?', required: false },
    ],
    opensOn: '2026-11-09',
    closesOn: '2026-11-20',
    ...over,
  });

  const published = async (input: SurveyInput) => {
    const { id } = await as(hr, (s) => createSurvey(s, input));
    await as(hr, (s) => publishSurvey(s, id));
    return id;
  };

  const answer = (surveyId: string, who: CrewMember, scale: number, why?: string) =>
    as(who.actor, (s) =>
      submitSurvey(s, {
        surveyId,
        answers: { scale, nps: scale * 2, ...(why ? { why } : {}) },
      }),
    );

  const closed = async (surveyId: string): Promise<SurveyResults> => {
    await as(hr, (s) => closeSurvey(s, surveyId));
    return as(hr, (s) => surveyResults(s, surveyId));
  };

  const departmentBreakdown = (results: SurveyResults) => {
    const question = results.questions.find((q) => q.id === 'scale')!;
    if (question.kind === 'text' || !question.shown) throw new Error('not shown');
    return {
      total: question.total.answered,
      shown: question.breakdowns[0]!.groups.map((g) => [
        results.labels.department![g.value],
        g.figures.answered,
      ]),
    };
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedEngagementForTest(t);
    setEngagementClockOverride(() => clock);
    hr = await t.actor('hradmin');
    admin = await t.actor('admin');
    crew = await createCrew(t, 'ANON', {
      solo: ['L7'],
      four: ['L7', 'L7', 'L7', 'L7'],
      six: ['L7', 'L7', 'L7', 'L7', 'L7', 'L7'],
      mixed: ['L7', 'L3', 'L3', 'L3', 'L3', 'L3'],
    });
  });

  afterAll(async () => {
    setEngagementClockOverride(null);
    await t?.drop();
  });

  describe('what the database holds', () => {
    let surveyId = '';
    const writers: { person: CrewMember; words: string }[] = [];

    beforeAll(async () => {
      surveyId = await published(survey(['six', 'mixed']));
      const people = [...crew.members.six!, ...crew.members.mixed!.slice(0, 5)];
      for (const [i, person] of people.entries()) {
        const words = `marker-${i}-${person.personId.slice(0, 6)}`;
        await answer(surveyId, person, (i % 5) + 1, words);
        writers.push({ person, words });
      }
    });

    it('keeps no column that names, times or orders a person', async () => {
      const columns = async (table: string) =>
        (
          await db().execute(
            sql`select column_name from information_schema.columns where table_name = ${table} order by ordinal_position`,
          )
        ).rows.map((r) => r.column_name);
      expect(await columns('engagement_survey_responses')).toEqual([
        'id',
        'org_id',
        'survey_id',
        'payload_enc',
      ]);
      expect(await columns('engagement_survey_participations')).toEqual([
        'org_id',
        'survey_id',
        'person_id',
      ]);
    });

    it('gives every answer and every "has answered" row one and the same transaction id', async () => {
      const found = await as(hr, (s) =>
        rows(
          s,
          sql`select distinct x from (
                select xmin::text as x from engagement_survey_responses where survey_id = ${surveyId}
                union all
                select xmin::text from engagement_survey_participations where survey_id = ${surveyId}
              ) both_tables`,
        ),
      );
      expect(found).toHaveLength(1);
    });

    it('joins on transaction id to every answer at once, which names nobody', async () => {
      const [joined] = await as(hr, (s) =>
        rows(
          s,
          sql`select count(*)::int as n from engagement_survey_participations p
              join engagement_survey_responses r on r.xmin = p.xmin and r.survey_id = p.survey_id
              where p.survey_id = ${surveyId}`,
        ),
      );
      expect(joined!.n).toBe(writers.length * writers.length);
    });

    it('does not line up by place in the table', async () => {
      const participants = await as(hr, (s) =>
        rows(
          s,
          sql`select person_id from engagement_survey_participations where survey_id = ${surveyId} order by ctid`,
        ),
      );
      const stored = await as(hr, (s) =>
        rows(
          s,
          sql`select payload_enc from engagement_survey_responses where survey_id = ${surveyId} order by ctid`,
        ),
      );
      const words: string[] = [];
      for (const row of stored) {
        const open = await unseal(t.orgId, surveyId, row.payload_enc as string, stored.length);
        words.push(open.answers.why as string);
      }
      const submitted = writers.map((w) => w.words);
      const ofParticipants = participants.map(
        (p) => writers.find((w) => w.person.personId === p.person_id)!.words,
      );
      // With eleven writers each of these matches by chance once in forty million runs.
      expect(words).not.toEqual(submitted);
      expect(ofParticipants).not.toEqual(submitted);
      expect(words).not.toEqual(ofParticipants);
    });

    it('holds ciphertext only: no SQL can read an answer or a department', async () => {
      const stored = await db()
        .select()
        .from(engagementSurveyResponses)
        .where(eq(engagementSurveyResponses.surveyId, surveyId));
      const text = JSON.stringify(stored);
      expect(text).not.toContain('marker-');
      for (const id of Object.values(crew.departments)) expect(text).not.toContain(id);
      for (const w of writers) expect(text).not.toContain(w.person.personId);
      expect(new Set(stored.map((r) => r.payloadEnc.length)).size).toBe(1);
    });

    it('writes the words in no other table: no audit entry, notice or job holds them', async () => {
      const tables = (
        await db().execute(
          sql`select table_schema, table_name from information_schema.tables
              where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')`,
        )
      ).rows as { table_schema: string; table_name: string }[];
      expect(tables.length).toBeGreaterThan(50);
      for (const table of tables) {
        const [hit] = (
          await db().execute(
            sql`select count(*)::int as n from ${sql.identifier(table.table_schema)}.${sql.identifier(table.table_name)} x where x::text like '%marker-%'`,
          )
        ).rows;
        expect(`${table.table_name}: ${hit!.n}`).toBe(`${table.table_name}: 0`);
      }
    });

    it('writes no audit entry and no notice when somebody answers', async () => {
      const count = async () => ({
        audit: (await db().select({ id: auditLog.id }).from(auditLog)).length,
        notices: (await db().select({ id: notifications.id }).from(notifications)).length,
      });
      const before = await count();
      await answer(surveyId, crew.members.mixed![5]!, 3);
      expect(await count()).toEqual(before);
    });

    it('leaves nothing to compare between two looks: every answer gets a new id and ciphertext', async () => {
      const id = await published(survey(['six']));
      const [first, second, third] = crew.members.six!;
      await answer(id, first!, 4);
      await answer(id, second!, 2);
      const look = () =>
        db()
          .select()
          .from(engagementSurveyResponses)
          .where(eq(engagementSurveyResponses.surveyId, id));
      const before = await look();
      await answer(id, third!, 5);
      const after = await look();
      expect(after).toHaveLength(3);
      const seen = new Set(before.flatMap((r) => [r.id, r.payloadEnc]));
      expect(after.filter((r) => seen.has(r.id) || seen.has(r.payloadEnc))).toEqual([]);
    });

    it("lets the application's role write neither table", async () => {
      for (const statement of [
        sql`insert into engagement_survey_responses (org_id, survey_id, payload_enc) values (${t.orgId}, ${surveyId}, 'x')`,
        sql`update engagement_survey_responses set payload_enc = 'x'`,
        sql`delete from engagement_survey_responses`,
        sql`insert into engagement_survey_participations (org_id, survey_id, person_id) values (${t.orgId}, ${surveyId}, ${crew.members.solo![0]!.personId})`,
        sql`update engagement_survey_participations set person_id = person_id`,
        sql`delete from engagement_survey_participations`,
        sql`delete from engagement_surveys where id = ${surveyId}`,
      ]) {
        expect(await refusal((s) => s.tx.execute(statement))).toContain('permission denied');
      }
    });

    it('refuses the writer function a second answer, a wrong count and another organisation', async () => {
      const call = (person: string, payloads: number) => (s: ScopedSession) =>
        s.tx.execute(
          sql`select engagement_submit_anonymous(${surveyId}::uuid, ${person}::uuid, array_fill('x'::text, array[${payloads}::int]))`,
        );
      const held = writers.length + 1;
      expect(await refusal(call(writers[0]!.person.personId, held + 1))).toContain(
        'already answered',
      );
      // The set it swaps in must be the old one and one more: not one, not the same size, not two more.
      for (const size of [1, held, held + 2]) {
        expect(await refusal(call(crew.members.solo![0]!.personId, size))).toContain(
          'do not add up',
        );
      }
      expect(
        await refusal(async (s) => {
          await s.tx.execute(sql`select set_config('app.org_id', ${randomUUID()}, true)`);
          await call(crew.members.solo![0]!.personId, held + 1)(s);
        }),
      ).toContain('takes no anonymous answer');
    });

    it('can never store a named answer for an anonymous survey', async () => {
      expect(
        await refusal((s) =>
          s.tx.execute(
            sql`insert into engagement_survey_named_responses (org_id, survey_id, person_id, payload_enc, answered_on)
                values (${t.orgId}, ${surveyId}, ${crew.members.solo![0]!.personId}, 'x', '2026-11-10')`,
          ),
        ),
      ).toContain('keeps no named answer');
    });

    it('cannot be made named, narrower or smaller after people answered', async () => {
      for (const change of [
        { anonymous: false },
        { minGroupSize: 3 },
        { groupAttributes: ['department', 'location'] },
        { status: 'draft' },
      ]) {
        expect(
          await refusal((s) =>
            s.tx.update(engagementSurveys).set(change).where(eq(engagementSurveys.id, surveyId)),
          ),
        ).toMatch(/cannot be (changed|reopened)/);
      }
    });

    it("gives the product's administrator no person beside an answer, open or closed", async () => {
      const everything = async () =>
        JSON.stringify([
          await as(admin, (s) => listSurveys(s)),
          await as(admin, (s) => getSurvey(s, surveyId)),
          await as(admin, (s) => surveyResults(s, surveyId)),
          await as(admin, (s) => enpsTrend(s)),
        ]);
      const open = await as(admin, (s) => surveyResults(s, surveyId));
      expect(open.state).toBe('open');
      expect(open.questions).toEqual([]);
      // No night has passed since it was published: not even a number yet.
      expect(open.answered).toBeNull();
      const whileOpen = await everything();
      expect(whileOpen).not.toContain('marker-');
      await as(hr, (s) => closeSurvey(s, surveyId));
      const afterwards = await everything();
      expect(afterwards).toContain('marker-');
      for (const w of writers) {
        expect(afterwards).not.toContain(w.person.personId);
        expect(afterwards).not.toContain(w.person.name);
      }
    });

    it('stays closed once its results can be read', async () => {
      expect(
        await refusal((s) =>
          s.tx
            .update(engagementSurveys)
            .set({ status: 'open', closesOn: '2026-12-31' })
            .where(eq(engagementSurveys.id, surveyId)),
        ),
      ).toContain('cannot be reopened');
      expect(await codeOf(answer(surveyId, crew.members.solo![0]!, 1))).toBe(
        'errors.engagement.surveyNotOpen',
      );
    });
  });

  describe('the smallest group', () => {
    const everyoneAnswers = async (departments: string[], scale: (d: string) => number) => {
      const id = await published(survey(departments));
      for (const d of departments) {
        for (const person of crew.members[d]!) await answer(id, person, scale(d));
      }
      return closed(id);
    };

    it('never shows a department of one, nor lets it be had by subtraction', async () => {
      const results = await everyoneAnswers(['solo', 'six'], (d) => (d === 'solo' ? 1 : 5));
      // Total less "six" would be the one person, so "six" is hidden too.
      expect(departmentBreakdown(results)).toEqual({ total: 7, shown: [] });
    });

    it('shows the large department when the hidden ones add up to the minimum', async () => {
      const results = await everyoneAnswers(['solo', 'four', 'six'], (d) => (d === 'six' ? 5 : 1));
      expect(departmentBreakdown(results)).toEqual({ total: 11, shown: [['ANON six', 6]] });
    });

    it('shows neither a department of four beside one of six', async () => {
      const results = await everyoneAnswers(['four', 'six'], () => 3);
      expect(departmentBreakdown(results)).toEqual({ total: 10, shown: [] });
    });

    it('does not even store the group of somebody in a group too small to show', async () => {
      const id = await published(survey(['solo', 'six']));
      await answer(id, crew.members.solo![0]!, 2);
      const [row] = await db()
        .select()
        .from(engagementSurveyResponses)
        .where(eq(engagementSurveyResponses.surveyId, id));
      expect((await unseal(t.orgId, id, row!.payloadEnc, 1)).groups).toEqual({ department: null });
      const form = await as(crew.members.six![0]!.actor, (s) => surveyForm(s, id));
      expect(form.kept).toEqual([{ attribute: 'department', value: 'ANON six' }]);
      const alone = await as(crew.members.solo![0]!.actor, (s) => surveyForm(s, id));
      expect(alone.kept).toEqual([{ attribute: 'department', value: null }]);
    });

    it('never publishes two groups that differ by one person, across breakdowns', async () => {
      // Department "six" (6 people, all in the Team band) sits inside the Team band (7 people).
      const id = await published(
        survey(['six', 'mixed'], { groupAttributes: ['department', 'grade_band'] }),
      );
      for (const d of ['six', 'mixed']) {
        for (const person of crew.members[d]!) await answer(id, person, d === 'six' ? 5 : 1);
      }
      const results = await closed(id);
      const question = results.questions.find((q) => q.id === 'scale')!;
      if (question.kind === 'text' || !question.shown) throw new Error('not shown');
      const [departments, bands] = question.breakdowns;
      expect(departments!.groups.map((g) => g.figures.answered)).toEqual([6, 6]);
      expect(bands!.groups).toEqual([]);
    });

    it('says nothing at all below the minimum, text included', async () => {
      const id = await published(survey(['six']));
      for (const person of crew.members.six!.slice(0, 4)) await answer(id, person, 4, 'fine');
      const results = await closed(id);
      expect(results.state).toBe('too_few');
      expect(results.questions).toEqual([]);
      expect(await as(hr, (s) => enpsTrend(s))).not.toContainEqual(
        expect.objectContaining({ surveyId: id }),
      );
    });

    it('refuses to open for an audience smaller than the minimum', async () => {
      const { id } = await as(hr, (s) => createSurvey(s, survey(['four'])));
      expect(await codeOf(as(hr, (s) => publishSurvey(s, id)))).toBe(
        'errors.engagement.audienceTooSmall',
      );
    });

    it('cannot be set below three, and a published survey keeps its own', async () => {
      const id = await published(survey(['six']));
      expect(
        await codeOf(as(hr, (s) => saveSettings(s, { minGroupSize: 2, reminderEveryDays: 3 }))),
      ).toBe('errors.engagement.settings');
      await as(hr, (s) => saveSettings(s, { minGroupSize: 3, reminderEveryDays: 3 }));
      expect((await as(hr, (s) => getSettings(s))).minGroupSize).toBe(3);
      expect((await as(hr, (s) => getSurvey(s, id))).minGroupSize).toBe(5);
      await as(hr, (s) => saveSettings(s, { minGroupSize: 5, reminderEveryDays: 3 }));
    });
  });

  describe('what a look at the tables, or a second figure, might give away', () => {
    it('seals every answer at one length, whatever was written and in whatever script', async () => {
      const id = await published(survey(['six']));
      const [plain, hindi, long, odd] = crew.members.six!;
      await answer(id, plain!, 3);
      await answer(id, hindi!, 3, 'काम अच्छा चल रहा है। '.repeat(45));
      await answer(id, long!, 3, 'x'.repeat(1000));
      await answer(id, odd!, 3, `\u0001\u0002 half \uD800 letter ${'😀'.repeat(400)}`);
      const stored = await db()
        .select()
        .from(engagementSurveyResponses)
        .where(eq(engagementSurveyResponses.surveyId, id));
      expect(stored).toHaveLength(4);
      expect(new Set(stored.map((r) => r.payloadEnc.length)).size).toBe(1);
    });

    it('sends the set in an order of its own, with nothing but the answers inside', async () => {
      const id = await published(survey(['six', 'mixed']));
      const writers = [...crew.members.six!, ...crew.members.mixed!];
      // What leaves the application on each submit, read off the connection itself: it is what a
      // statement log would hold, beside the id of the person answering.
      const client = await t.client.pool.connect();
      const proto = Object.getPrototypeOf(client) as { query: (...args: unknown[]) => unknown };
      client.release();
      const original = proto.query;
      const sent: string[][] = [];
      proto.query = function seen(this: unknown, ...args: unknown[]) {
        const first = args[0] as { text?: string; values?: unknown[] } | string;
        const text = typeof first === 'string' ? first : (first.text ?? '');
        if (text.includes('engagement_submit_anonymous')) {
          const params = (args[1] ?? (first as { values?: unknown[] }).values) as string[];
          sent.push(params.slice(2));
        }
        return original.apply(this, args);
      };
      try {
        for (const [i, person] of writers.entries()) await answer(id, person, 3, `order-${i}`);
      } finally {
        proto.query = original;
      }
      expect(sent).toHaveLength(writers.length);

      const places: number[] = [];
      for (const [i, payloads] of sent.entries()) {
        const plain: { a: { why: string }; g: unknown }[] = [];
        for (const payload of payloads) {
          const json = await getFieldCipher().decrypt(payload, {
            orgId: t.orgId,
            purpose: `engagement_survey_responses.payload:${id}:${payloads.length}`,
          });
          const parsed = JSON.parse(json) as { a: { why: string }; g: unknown };
          // Nothing that could be followed from one sealing to the next: answers and groups only.
          expect(Object.keys(parsed)).toEqual(['a', 'g']);
          plain.push(parsed);
        }
        places.push(plain.findIndex((p) => p.a.why === `order-${i}`));
      }
      expect(places.every((place) => place >= 0)).toBe(true);
      // Not always last, not always first, and somewhere in between at least once. With twelve
      // writers a fair shuffle fails one of these about four times in a million runs.
      expect(places.some((place, i) => place !== i)).toBe(true);
      expect(places.some((place, i) => i > 0 && place !== 0)).toBe(true);
      expect(places.some((place, i) => place > 0 && place < i)).toBe(true);
    });

    it('sends every reminder to all who were asked, whoever has answered', async () => {
      const none = await published(survey(['six'], { title: 'Remind none' }));
      const some = await published(survey(['six'], { title: 'Remind some' }));
      for (const person of crew.members.six!.slice(0, 3)) await answer(some, person, 3);
      await runEngagementJobs(db(), { now: new Date('2026-11-13T10:00:00+05:30') });
      const reminded = async (surveyId: string) =>
        (await db().select().from(notifications))
          .filter(
            (n) =>
              n.eventKey.startsWith('engagement.survey.reminder') &&
              JSON.stringify(n.link).includes(surveyId),
          )
          .map((n) => `${n.userId} ${n.eventKey}`)
          .sort();
      const asked = crew.members
        .six!.map((m) => `${m.actor.userId} engagement.survey.reminder_all`)
        .sort();
      expect(await reminded(none)).toEqual(asked);
      expect(await reminded(some)).toEqual(asked);
    });

    it('counts answers once a night, not as they arrive', async () => {
      const id = await published(
        survey(['six'], { title: 'Counted nightly', opensOn: '2026-11-10' }),
      );
      const [first, second, third] = crew.members.six!;
      const shown = async () => (await as(hr, (s) => listSurveys(s))).find((x) => x.id === id)!;
      const night = (date: string) =>
        runEngagementJobs(db(), { now: new Date(`${date}T00:20:00+05:30`) });
      await answer(id, first!, 3);
      await answer(id, second!, 3);
      await night('2026-11-10');
      expect((await shown()).answered).toBeNull();
      await night('2026-11-11');
      expect((await shown()).answered).toBe(2);
      await answer(id, third!, 3);
      await night('2026-11-11');
      expect((await shown()).answered).toBe(2);
      await night('2026-11-12');
      expect((await shown()).answered).toBe(3);
    });

    /** The writer called directly, as whoever holds the application's role could. */
    const write = (surveyId: string, personId: string, payloads: string[]) => (x: ScopedSession) =>
      x.tx.execute(
        sql`select engagement_submit_anonymous(${surveyId}::uuid, ${personId}::uuid, array[${sql.join(
          payloads.map((p) => sql`${p}`),
          sql`, `,
        )}]::text[])`,
      );
    const stored = async (surveyId: string) =>
      (
        await db()
          .select()
          .from(engagementSurveyResponses)
          .where(eq(engagementSurveyResponses.surveyId, surveyId))
      ).map((r) => r.payloadEnc);
    it('takes no answer twice, and a copy sealed again for no set cannot be made', async () => {
      const id = await published(survey(['six']));
      const [first, second] = crew.members.six!;
      await answer(id, first!, 1, 'copy me');
      const [only] = await stored(id);
      expect(await refusal(write(id, second!.personId, [only!, only!]))).toContain(
        'the same answer twice',
      );
      expect(await stored(id)).toEqual([only]);
    });

    it('fails every read of a survey an older sealing was put back into, and only that one', async () => {
      // A sound survey beside it, to show what keeps working.
      const sound = await published(survey(['six'], { title: 'Beside the replay' }));
      for (const person of crew.members.six!) await answer(sound, person, 5);
      await as(hr, (x) => closeSurvey(x, sound));

      const id = await published(survey(['six'], { title: 'Replayed' }));
      const [first, second, third, fourth] = crew.members.six!;
      await answer(id, first!, 1, 'replay me');
      const [older] = await stored(id);
      await answer(id, second!, 4);
      // Three different sealed values, one of them the first answer as it was before: the writer
      // cannot tell, and nothing that reads the set will have it.
      await as(hr, write(id, third!.personId, [...(await stored(id)), older!]));
      expect(await stored(id)).toHaveLength(3);

      // The next answer reads the set, and so do the results and the trend.
      expect(await codeOf(answer(id, fourth!, 5))).toBe('errors.engagement.answersDamaged');
      await as(hr, (x) => closeSurvey(x, id));
      expect(await codeOf(as(hr, (x) => surveyResults(x, id)))).toBe(
        'errors.engagement.answersDamaged',
      );
      const trend = await as(hr, (x) => enpsTrend(x));
      expect(trend.find((point) => point.surveyId === id)).toMatchObject({
        total: null,
        departments: [],
      });
      expect(trend.find((point) => point.surveyId === sound)!.total).toMatchObject({ score: 100 });
      const beside = await as(hr, (x) => surveyResults(x, sound));
      expect(beside).toMatchObject({ state: 'shown', answered: 6 });
      await db().delete(engagementSurveys).where(eq(engagementSurveys.id, id));
    });

    it('fails a damaged survey alone, and says which', async () => {
      const make = async (title: string) => {
        const id = await published(survey(['six'], { title }));
        for (const person of crew.members.six!) await answer(id, person, 5);
        await as(hr, (s) => closeSurvey(s, id));
        return id;
      };
      const sound = await make('Sound');
      const damaged = await make('Damaged');
      const [row] = await db()
        .select()
        .from(engagementSurveyResponses)
        .where(eq(engagementSurveyResponses.surveyId, damaged));
      await db()
        .update(engagementSurveyResponses)
        .set({ payloadEnc: `${row!.payloadEnc.slice(0, -8)}AAAAAAAA` })
        .where(eq(engagementSurveyResponses.id, row!.id));
      const trend = await as(hr, (s) => enpsTrend(s));
      expect(trend.find((p) => p.surveyId === damaged)!.total).toBeNull();
      expect(trend.find((p) => p.surveyId === sound)!.total).toMatchObject({ score: 100 });
      expect(await codeOf(as(hr, (s) => surveyResults(s, damaged)))).toBe(
        'errors.engagement.answersDamaged',
      );
      await db().delete(engagementSurveys).where(eq(engagementSurveys.id, damaged));
    });

    it('shows the trend no department the results page hides', async () => {
      // Department "six" sits inside the Team band of seven: the page shows departments and hides
      // the bands. Were the department alone asked first, the trend could show what the page hides.
      const id = await published(
        survey(['six', 'mixed'], { groupAttributes: ['grade_band', 'department'] }),
      );
      for (const d of ['six', 'mixed']) {
        for (const person of crew.members[d]!) await answer(id, person, d === 'six' ? 5 : 1);
      }
      const results = await closed(id);
      const question = results.questions.find((q) => q.id === 'nps')!;
      if (question.kind === 'text' || !question.shown) throw new Error('not shown');
      const onPage = question.breakdowns.find((b) => b.attribute === 'department')!.groups;
      const point = (await as(hr, (s) => enpsTrend(s))).find((x) => x.surveyId === id)!;
      expect(point.departments.map((d) => d.answered)).toEqual(
        onPage.map((g) => g.figures.answered),
      );
      expect(onPage).toEqual([]);
    });
  });

  describe('who has answered', () => {
    const listOf = (id: string) =>
      db()
        .select()
        .from(engagementSurveyParticipations)
        .where(eq(engagementSurveyParticipations.surveyId, id));
    const surveyRow = async (id: string) =>
      (await db().select().from(engagementSurveys).where(eq(engagementSurveys.id, id)))[0]!;
    const threeAnswered = async (over: Partial<SurveyInput> = {}) => {
      const id = await published(survey(['six'], over));
      for (const person of crew.members.six!.slice(0, 3)) await answer(id, person, 3);
      return id;
    };

    it('is deleted when HR closes the survey, and only the number is kept', async () => {
      const id = await threeAnswered();
      expect(await listOf(id)).toHaveLength(3);
      await as(hr, (s) => closeSurvey(s, id));
      expect(await listOf(id)).toEqual([]);
      expect((await surveyRow(id)).answeredCount).toBe(3);
      expect((await as(hr, (s) => listSurveys(s))).find((x) => x.id === id)!.answered).toBe(3);
      expect((await as(hr, (s) => surveyResults(s, id))).answered).toBe(3);
      expect(
        await refusal((s) =>
          s.tx
            .update(engagementSurveys)
            .set({ answeredCount: 9 })
            .where(eq(engagementSurveys.id, id)),
        ),
      ).toContain('cannot be reopened');
    });

    it('is deleted as well when the date closes the survey', async () => {
      const id = await threeAnswered({ closesOn: '2026-11-10' });
      setEngagementClockOverride(() => new Date('2026-11-11T10:00:00+05:30'));
      try {
        await as(hr, (s) => surveyResults(s, id));
      } finally {
        setEngagementClockOverride(() => clock);
      }
      expect(await listOf(id)).toEqual([]);
      expect((await surveyRow(id)).answeredCount).toBe(3);
    });
  });

  describe('answering', () => {
    it('takes one answer each, only from the audience', async () => {
      const id = await published(survey(['six']));
      const person = crew.members.six![0]!;
      await answer(id, person, 4);
      expect(await codeOf(answer(id, person, 1))).toBe('errors.engagement.alreadyAnswered');
      expect(await codeOf(answer(id, crew.members.solo![0]!, 1))).toBe(
        'errors.engagement.surveyNotOpen',
      );
      const outsider = crew.members.four![0]!.actor;
      expect(await codeOf(as(outsider, (s) => surveyForm(s, id)))).toBe(
        'errors.engagement.surveyNotOpen',
      );
      expect((await as(outsider, (s) => mySurveys(s))).map((x) => x.id)).not.toContain(id);
      expect((await as(person.actor, (s) => mySurveys(s))).find((x) => x.id === id)).toMatchObject({
        answered: true,
      });
      const participants = await db()
        .select()
        .from(engagementSurveyParticipations)
        .where(eq(engagementSurveyParticipations.surveyId, id));
      expect(participants).toHaveLength(1);
    });

    it('says a named survey is named, and shows HR who said what', async () => {
      const id = await published(survey(['six'], { anonymous: false, title: 'Named check-in' }));
      const person = crew.members.six![0]!;
      expect((await as(person.actor, (s) => surveyForm(s, id))).anonymous).toBe(false);
      await answer(id, person, 4, 'named words');
      const results = await as(hr, (s) => surveyResults(s, id));
      expect(results.state).toBe('shown');
      expect(results.named).toEqual([
        { name: person.name, answers: { scale: 4, nps: 8, why: 'named words' } },
      ]);
    });
  });

  // Last: it fills the organisation with people nobody else in this file should meet.
  describe('a large audience', () => {
    it('takes the five hundredth answer, and reads the results, well within bounds', async () => {
      // Three written questions: the widest sealed answer a survey can have.
      const questions = [
        { id: 'scale', kind: 'scale' as const, prompt: 'How was your month?' },
        { id: 'nps', kind: 'nps' as const, prompt: 'Would you recommend us?' },
        ...['why', 'more', 'else'].map((key) => ({
          id: key,
          kind: 'text' as const,
          prompt: key,
          options: [],
          required: false,
        })),
      ];
      const id = await published(survey(['six'], { questions }));
      const stored = (await as(hr, (x) => getSurvey(x, id))).questions;
      // 499 earlier answers written as the owner: through the function they would take 499 rewrites.
      const others = await db()
        .insert(people)
        .values(
          Array.from({ length: 499 }, (_, i) => ({
            orgId: t.orgId,
            fullName: `Bulk respondent ${i}`,
          })),
        )
        .returning({ id: people.id });
      const earlier: string[] = [];
      for (let i = 0; i < others.length; i += 1) {
        earlier.push(
          await seal(
            t.orgId,
            id,
            { answers: { scale: 3, nps: 7 }, groups: { department: null } },
            answerSize(stored),
            // Members of the set of 499 they stand in.
            499,
          ),
        );
      }
      await db()
        .insert(engagementSurveyResponses)
        .values(earlier.map((payloadEnc) => ({ orgId: t.orgId, surveyId: id, payloadEnc })));
      await db()
        .insert(engagementSurveyParticipations)
        .values(others.map((p) => ({ orgId: t.orgId, surveyId: id, personId: p.id })));

      let started = performance.now();
      await answer(id, crew.members.six![0]!, 4, 'the five hundredth');
      const submit = performance.now() - started;
      started = performance.now();
      const results = await closed(id);
      const read = performance.now() - started;
      console.info(`500 answers: submit ${Math.round(submit)} ms, results ${Math.round(read)} ms`);
      expect(results.answered).toBe(500);
      // Generous on purpose: these take well under a few seconds on a laptop.
      expect(submit).toBeLessThan(15_000);
      expect(read).toBeLessThan(15_000);
    }, 120_000);
  });
});
