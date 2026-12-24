import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from '@solarhr/db/orm';
import {
  auditLog,
  engagementAnnouncements,
  joiningAcknowledgements,
  joiningPolicies,
  joiningPolicyVersions,
  employments,
  people,
  positions,
  positionVersions,
  notifications,
  roleAssignments,
  rolePermissions,
  engagementSurveys,
} from '@solarhr/db';
import {
  approveRequest,
  loadActor,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import {
  acknowledgeAnnouncement,
  announcementReport,
  createAnnouncement,
  createSurvey,
  engagementWork,
  giveKudos,
  hideKudos,
  homeEngagement,
  listAnnouncements,
  listNominations,
  listPolicies,
  listValues,
  myAnnouncements,
  mySurveys,
  nominate,
  openAnnouncement,
  policyReport,
  publishAnnouncement,
  publishPolicy,
  publishSurvey,
  recognitionFeed,
  runEngagementJobs,
  setEngagementClockOverride,
  submitSurvey,
  withdrawAnnouncement,
  listAwardTypes,
  type AnnouncementInput,
} from './index';
import { createCrew, grantRole, seedEngagementForTest, type Crew } from './testing';

/*
 * Recognition, awards, announcements, policies and the calendar job, with invented people. The
 * audience tests take every route an outsider has. The clock is pinned per step.
 */

const gate = await databaseTestGate();
const at = (date: string) => new Date(`${date}T10:00:00+05:30`);
let clock = at('2026-11-10');
const pin = (date: string) => {
  clock = at(date);
};

describe.skipIf(!gate.available)('engagement (database)', () => {
  let t: SeededTestDatabase;
  let crew: Crew;
  let hr: Actor;
  let lead: Actor;
  let otherLead: Actor;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const codeOf = async (promise: Promise<unknown>) => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      return (error as { code: string }).code;
    }
  };
  const member = (department: string, i: number) => crew.members[department]![i]!;
  const noticesOf = async (actor: Actor) =>
    db().select().from(notifications).where(eq(notifications.userId, actor.userId!));
  const actionsOn = async (entityId: string) =>
    (await db().select().from(auditLog).where(eq(auditLog.entityId, entityId))).map(
      (a) => a.action,
    );

  const only = (department: string) => ({
    departmentIds: [crew.departments[department]!],
    locationIds: [],
    gradeIds: [],
    legalEntityIds: [],
  });

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedEngagementForTest(t);
    setEngagementClockOverride(() => clock);
    hr = await t.actor('hradmin');
    // The joining module's own right to ask for signatures (its reference data grants it on a site).
    for (const permission of ['joining.policy.manage', 'joining.policy.read']) {
      await db()
        .insert(rolePermissions)
        .values({ orgId: t.orgId, roleId: t.id('role:hr_admin'), permission })
        .onConflictDoNothing();
    }
    hr = await t.actor('hradmin');
    crew = await createCrew(t, 'ENG', {
      north: ['L3', 'L7', 'L7', 'L7', 'L7', 'L7'],
      south: ['L3', 'L7', 'L7'],
    });
    const manager = (department: string) => {
      const userId = member(department, 0).actor.userId!;
      const actor = () => loadActor(db(), { orgId: t.orgId, userId });
      return grantRole({ ...t, userId: () => userId, actor }, userId, 'hiring_manager');
    };
    lead = await manager('north');
    otherLead = await manager('south');
  });

  afterAll(async () => {
    setEngagementClockOverride(null);
    await t?.drop();
  });

  describe('recognition', () => {
    let valueId = '';
    let kudosId = '';

    beforeAll(async () => {
      pin('2026-11-10');
      valueId = (await as(hr, (s) => listValues(s)))[0]!.id;
    });

    it('thanks a colleague in public, never oneself, and tells the receiver', async () => {
      const from = member('north', 1);
      const to = member('south', 1);
      expect(
        await codeOf(
          as(from.actor, (s) =>
            giveKudos(s, { toPersonId: from.personId, valueId, message: 'me' }),
          ),
        ),
      ).toBe('errors.engagement.kudosSelf');
      ({ id: kudosId } = await as(from.actor, (s) =>
        giveKudos(s, { toPersonId: to.personId, valueId, message: 'Stayed till the panels held' }),
      ));
      const feed = await as(member('north', 2).actor, (s) => recognitionFeed(s));
      expect(feed[0]).toMatchObject({ toName: to.name, fromName: from.name, on: '2026-11-10' });
      expect((await noticesOf(to.actor)).map((n) => n.title)).toContain('You were thanked');
    });

    it('lets only HR hide a note, with a reason that is audited', async () => {
      const bystander = member('north', 2).actor;
      expect(
        await codeOf(as(bystander, (s) => hideKudos(s, { id: kudosId, reason: 'no reason' }))),
      ).toBe('errors.core.accessDenied');
      await as(hr, (s) => hideKudos(s, { id: kudosId, reason: 'Named a customer' }));
      expect(await as(bystander, (s) => recognitionFeed(s))).toEqual([]);
      expect((await as(hr, (s) => recognitionFeed(s)))[0]).toMatchObject({
        hiddenReason: 'Named a customer',
      });
      expect(await actionsOn(kudosId)).toContain('engagement.kudos.hide');
    });

    it('announces an award only after somebody else than the nominator and nominee approves', async () => {
      const nominator = member('north', 1);
      const nominee = member('north', 2);
      const type = (await as(hr, (s) => listAwardTypes(s)))[0]!;
      expect(
        await codeOf(
          as(nominator.actor, (s) =>
            nominate(s, { typeId: type.id, personId: nominator.personId, citation: 'me again' }),
          ),
        ),
      ).toBe('errors.engagement.nominateSelf');
      const { id } = await as(nominator.actor, (s) =>
        nominate(s, { typeId: type.id, personId: nominee.personId, citation: 'Saved the roof' }),
      );
      const [pending] = await as(hr, (s) => listNominations(s));
      expect(pending).toMatchObject({ id, status: 'pending', personName: nominee.name });
      expect(await as(nominee.actor, (s) => listNominations(s))).toEqual([]);
      expect(await as(nominee.actor, (s) => recognitionFeed(s))).toEqual([]);
      expect(
        await codeOf(as(nominator.actor, (s) => approveRequest(s, pending!.requestId!))),
      ).not.toBe('NOT REFUSED');
      await as(hr, (s) => approveRequest(s, pending!.requestId!));
      expect((await as(nominee.actor, (s) => recognitionFeed(s)))[0]).toMatchObject({
        kind: 'award',
        toName: nominee.name,
        message: 'Saved the roof',
      });
      expect(await actionsOn(id)).toEqual(
        expect.arrayContaining(['engagement.award.nominate', 'engagement.award.approved']),
      );
    });
  });

  describe('announcements', () => {
    let id = '';
    const insider = () => member('north', 1);
    const outsider = () => member('south', 1);
    const input = (over: Partial<AnnouncementInput> = {}): AnnouncementInput => ({
      title: 'North yard closes on Friday',
      body: 'Move the trackers before noon.',
      audience: only('north'),
      publishOn: '2026-11-10',
      mustAcknowledge: true,
      ackDueOn: '2026-11-13',
      ...over,
    });

    beforeAll(async () => {
      pin('2026-11-10');
      ({ id } = await as(hr, (s) => createAnnouncement(s, input())));
      expect(await as(insider().actor, (s) => myAnnouncements(s))).toEqual([]);
      await as(hr, (s) => publishAnnouncement(s, id));
    });

    it('reaches its audience and records who read and acknowledged', async () => {
      expect((await as(insider().actor, (s) => myAnnouncements(s))).map((a) => a.id)).toEqual([id]);
      expect((await as(insider().actor, (s) => engagementWork(s))).acknowledgements).toHaveLength(
        1,
      );
      expect((await as(insider().actor, (s) => openAnnouncement(s, id))).body).toContain(
        'trackers',
      );
      await as(insider().actor, (s) => acknowledgeAnnouncement(s, id));
      await as(insider().actor, (s) => acknowledgeAnnouncement(s, id));
      const report = await as(hr, (s) => announcementReport(s, id));
      expect(report.rows).toHaveLength(6);
      expect(report.rows.filter((r) => r.acknowledgedOn)).toEqual([
        expect.objectContaining({ name: insider().name, acknowledgedOn: '2026-11-10' }),
      ]);
      expect((await actionsOn(id)).filter((a) => a.endsWith('.acknowledge'))).toHaveLength(1);
    });

    it('gives somebody outside the audience nothing by any route', async () => {
      const actor = outsider().actor;
      expect(await as(actor, (s) => myAnnouncements(s))).toEqual([]);
      expect((await as(actor, (s) => engagementWork(s))).acknowledgements).toEqual([]);
      expect(await codeOf(as(actor, (s) => openAnnouncement(s, id)))).toBe('errors.core.notFound');
      expect(await codeOf(as(actor, (s) => acknowledgeAnnouncement(s, id)))).toBe(
        'errors.core.notFound',
      );
      expect(await codeOf(as(actor, (s) => announcementReport(s, id)))).toBe(
        'errors.core.accessDenied',
      );
      expect(await codeOf(as(actor, (s) => listAnnouncements(s)))).toBe('errors.core.accessDenied');
      expect(JSON.stringify(await noticesOf(actor))).not.toContain('North yard');
      // A manager of another team is as much an outsider.
      expect(await as(otherLead, (s) => listAnnouncements(s))).toEqual([]);
      expect(await codeOf(as(otherLead, (s) => announcementReport(s, id)))).toBe(
        'errors.core.notFound',
      );
    });

    it('shows a manager their own line only', async () => {
      const report = await as(lead, (s) => announcementReport(s, id));
      expect(report.rows.map((r) => r.name).sort()).toEqual(
        crew.members
          .north!.slice(1)
          .map((m) => m.name)
          .sort(),
      );
      expect(await as(lead, (s) => listAnnouncements(s))).toEqual([
        expect.objectContaining({ id, audience: 5, acknowledged: 1 }),
      ]);
    });

    it('reminds those who have not acknowledged, once per interval', async () => {
      pin('2026-11-13');
      const before = (await noticesOf(member('north', 2).actor)).length;
      await runEngagementJobs(db(), { now: clock });
      await runEngagementJobs(db(), { now: clock });
      expect((await noticesOf(member('north', 2).actor)).length).toBe(before + 1);
      expect((await noticesOf(insider().actor)).map((n) => n.title)).not.toContain(
        'Please acknowledge',
      );
    });

    it('keeps what was published, and hides what was withdrawn', async () => {
      await expect(
        as(hr, (s) =>
          s.tx
            .update(engagementAnnouncements)
            .set({ body: 'changed' })
            .where(eq(engagementAnnouncements.id, id)),
        ),
      ).rejects.toThrow();
      await as(hr, (s) => withdrawAnnouncement(s, id));
      expect(await as(insider().actor, (s) => myAnnouncements(s))).toEqual([]);
      expect(await codeOf(as(insider().actor, (s) => openAnnouncement(s, id)))).toBe(
        'errors.core.notFound',
      );
    });
  });

  describe('policies', () => {
    let policyId = '';
    const version = async (versionNo: number) => {
      await db().insert(joiningPolicyVersions).values({
        orgId: t.orgId,
        policyId,
        versionNo,
        templateKey: 'undertaking_test',
        effectiveFrom: '2026-01-01',
      });
    };
    const rowsOf = async () =>
      db()
        .select()
        .from(joiningAcknowledgements)
        .where(eq(joiningAcknowledgements.policyId, policyId));

    beforeAll(async () => {
      pin('2026-11-10');
      const [policy] = await db()
        .insert(joiningPolicies)
        .values({
          orgId: t.orgId,
          key: 'site_safety',
          title: 'Site safety rules',
          kind: 'undertaking',
          effectiveFrom: '2026-01-01',
        })
        .returning({ id: joiningPolicies.id });
      policyId = policy!.id;
      await version(1);
    });

    it('asks its audience through the joining module, and nobody else', async () => {
      const result = await as(hr, (s) =>
        publishPolicy(s, { policyKey: 'site_safety', audience: only('north'), dueDays: 7 }),
      );
      expect(result.asked).toBe(6);
      const rows = await rowsOf();
      expect(new Set(rows.map((r) => r.personId))).toEqual(
        new Set(crew.members.north!.map((m) => m.personId)),
      );
      expect(rows.every((r) => r.dueDate === '2026-11-17')).toBe(true);
    });

    it('asks again for a new version and keeps who was asked for which', async () => {
      await version(2);
      const run = await runEngagementJobs(db(), { now: clock });
      expect(run.asked).toBe(6);
      expect((await runEngagementJobs(db(), { now: clock })).asked).toBe(0);
      const report = await as(hr, (s) => policyReport(s, 'site_safety'));
      expect(report.rows).toHaveLength(12);
      expect(report.rows.filter((r) => r.inForce).map((r) => r.versionNo)).toEqual(
        Array.from({ length: 6 }, () => 2),
      );
    });

    it('reminds about the version in force only, once per person', async () => {
      pin('2026-11-20');
      await runEngagementJobs(db(), { now: clock });
      // Both versions are unsigned and past their date.
      const notices = (await noticesOf(member('north', 2).actor)).filter(
        (n) => n.eventKey === 'engagement.policy.reminder',
      );
      expect(notices).toHaveLength(1);
      pin('2026-11-10');
    });

    it('never asks somebody who has not joined yet: joining asks them itself', async () => {
      // The joining module asks before joining while there is no employment, and after joining in
      // the very transaction that creates it, so the publication never gets there first.
      const [seat] = await db()
        .select()
        .from(positionVersions)
        .where(eq(positionVersions.departmentId, crew.departments.north!))
        .limit(1);
      const [position] = await db()
        .insert(positions)
        .values({ orgId: t.orgId, code: 'ENG-JOINER' })
        .returning({ id: positions.id });
      await db()
        .insert(positionVersions)
        .values({ ...seat!, id: undefined, positionId: position!.id });
      const [joiner] = await db()
        .insert(people)
        .values({ orgId: t.orgId, fullName: 'Joins in December' })
        .returning({ id: people.id });
      const [candidate] = await db()
        .insert(people)
        .values({ orgId: t.orgId, fullName: 'Not hired yet' })
        .returning({ id: people.id });
      await db().insert(employments).values({
        orgId: t.orgId,
        personId: joiner!.id,
        positionId: position!.id,
        startDate: '2026-12-01',
      });
      await as(hr, (s) =>
        publishPolicy(s, { policyKey: 'site_safety', audience: only('north'), dueDays: 7 }),
      );
      await runEngagementJobs(db(), { now: clock });
      const asked = new Set((await rowsOf()).map((r) => r.personId));
      expect(asked.has(joiner!.id)).toBe(false);
      expect(asked.has(candidate!.id)).toBe(false);
    });

    it('shows a manager their own line only, and another team nothing', async () => {
      const report = await as(lead, (s) => policyReport(s, 'site_safety'));
      expect(new Set(report.rows.map((r) => r.name))).toEqual(
        new Set(crew.members.north!.slice(1).map((m) => m.name)),
      );
      expect(await as(otherLead, (s) => listPolicies(s))).toEqual([]);
      expect(await codeOf(as(otherLead, (s) => policyReport(s, 'site_safety')))).toBe(
        'errors.core.notFound',
      );
      expect(
        await codeOf(as(member('south', 1).actor, (s) => policyReport(s, 'site_safety'))),
      ).toBe('errors.core.accessDenied');
    });
  });

  describe('a grant limited to a department', () => {
    let desk: Actor;

    beforeAll(async () => {
      pin('2026-11-13');
      const userId = member('south', 2).actor.userId!;
      for (const role of ['hr_admin']) {
        await db()
          .insert(roleAssignments)
          .values({
            orgId: t.orgId,
            userId,
            roleId: t.id(`role:${role}`),
            scopeType: 'department',
            scopeRef: crew.departments.south!,
            effectiveFrom: '2024-04-01',
          });
      }
      desk = await loadActor(db(), { orgId: t.orgId, userId });
    });

    it('follows only that department, and publishes nothing for the whole company', async () => {
      const { id } = await as(hr, (s) =>
        createAnnouncement(s, {
          title: 'Both yards',
          body: 'For north and south.',
          audience: { ...only('north'), departmentIds: Object.values(crew.departments) },
          publishOn: '2026-11-13',
        }),
      );
      await as(hr, (s) => publishAnnouncement(s, id));
      const report = await as(desk, (s) => announcementReport(s, id));
      expect(report.rows.map((r) => r.name).sort()).toEqual(
        crew.members.south!.map((m) => m.name).sort(),
      );
      const signoffs = await as(desk, (s) => listPolicies(s));
      expect(signoffs).toEqual([]);
      expect(
        await codeOf(
          as(desk, (s) =>
            createSurvey(s, {
              title: 'x',
              anonymous: true,
              questions: [{ kind: 'scale', prompt: 'x' }],
              opensOn: '2026-11-13',
              closesOn: '2026-11-14',
            }),
          ),
        ),
      ).toBe('errors.core.accessDenied');
      expect(await codeOf(as(desk, (s) => withdrawAnnouncement(s, id)))).toBe(
        'errors.core.accessDenied',
      );
    });
  });

  describe('the calendar', () => {
    const pulse = {
      title: 'Weekly pulse',
      anonymous: false,
      audience: undefined,
      questions: [{ id: 'q', kind: 'scale' as const, prompt: 'This week?' }],
    };
    const runsOf = async (seriesId: string) =>
      db()
        .select()
        .from(engagementSurveys)
        .where(eq(engagementSurveys.seriesId, seriesId))
        .orderBy(engagementSurveys.occurrence);

    it('opens a scheduled survey on its date, reminds, closes it and opens the next run', async () => {
      pin('2026-11-16');
      const { id } = await as(hr, (s) =>
        createSurvey(s, {
          ...pulse,
          audience: only('south'),
          opensOn: '2026-11-18',
          closesOn: '2026-11-23',
          repeats: 'weekly',
        }),
      );
      expect(await as(hr, (s) => publishSurvey(s, id))).toEqual({ status: 'scheduled' });
      const person = member('south', 1);
      expect(await as(person.actor, (s) => mySurveys(s))).toEqual([]);

      pin('2026-11-18');
      expect((await runEngagementJobs(db(), { now: clock })).opened).toBe(1);
      expect((await as(person.actor, (s) => mySurveys(s))).map((x) => x.id)).toContain(id);
      await as(person.actor, (s) => submitSurvey(s, { surveyId: id, answers: { q: 4 } }));

      pin('2026-11-21');
      const owing = member('south', 2).actor;
      const before = (await noticesOf(owing)).length;
      const answeredBefore = (await noticesOf(person.actor)).length;
      await runEngagementJobs(db(), { now: clock });
      await runEngagementJobs(db(), { now: clock });
      expect((await noticesOf(owing)).length).toBe(before + 1);
      expect((await noticesOf(person.actor)).length).toBe(answeredBefore);

      pin('2026-11-25');
      await runEngagementJobs(db(), { now: clock });
      await runEngagementJobs(db(), { now: clock });
      const runs = await runsOf(id);
      expect(runs.map((r) => [r.occurrence, r.status, r.opensOn, r.closesOn])).toEqual([
        [1, 'closed', '2026-11-18', '2026-11-23'],
        [2, 'open', '2026-11-25', '2026-11-30'],
      ]);
    });
  });

  describe('the home page’s read of this module', () => {
    it('does not query once per survey, note or announcement', async () => {
      pin('2026-11-25');
      const person = member('south', 1);
      const count = async () => {
        const client = await t.client.pool.connect();
        const proto = Object.getPrototypeOf(client) as { query: (...args: unknown[]) => unknown };
        client.release();
        const original = proto.query;
        let queries = 0;
        proto.query = function counted(this: unknown, ...args: unknown[]) {
          queries += 1;
          return original.apply(this, args);
        };
        try {
          await as(person.actor, (s) => homeEngagement(s));
        } finally {
          proto.query = original;
        }
        return queries;
      };
      const before = await count();
      expect(before).toBeGreaterThan(5);
      expect(before).toBeLessThan(30);
      for (const title of ['One more', 'And another', 'A third']) {
        const { id } = await as(hr, (s) =>
          createSurvey(s, {
            title,
            anonymous: false,
            audience: only('south'),
            questions: [{ kind: 'scale', prompt: 'x' }],
            opensOn: '2026-11-25',
            closesOn: '2026-11-27',
          }),
        );
        await as(hr, (s) => publishSurvey(s, id));
      }
      const valueId = (await as(hr, (s) => listValues(s)))[0]!.id;
      for (const message of ['First', 'Second']) {
        await as(member('north', 1).actor, (s) =>
          giveKudos(s, { toPersonId: person.personId, valueId, message }),
        );
      }
      expect(await count()).toBe(before);
    });
  });
});
