import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, desc, eq, sql } from '@solarhr/db/orm';
import {
  approvalRequests,
  auditLog,
  rolePermissions,
  ruleVersions,
  caseAccessGrants,
  caseAttachments,
  caseConflicts,
  caseEntries,
  caseParties,
  caseState,
  committeeChanges,
  committeeMembers,
  committees,
  documents,
  notificationDeliveries,
  notifications,
  type Database,
} from '@solarhr/db';
import {
  approveRequest,
  systemActor,
  usersResource,
  withScope,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createMemoryObjectStore, setObjectStore } from '@solarhr/core/storage';
import { personActivity } from '@solarhr/module-people';
import {
  createSeededTestDatabase,
  databaseTestGate,
  type SeededTestDatabase,
} from '@solarhr/core/testing';
import { clearRuleBookCache, ruleRepository } from '@solarhr/module-rules';
import {
  addAttachment,
  addEntry,
  advanceStage,
  declareConflict,
  escalateLateMatters,
  fileAppeal,
  fileRespondentAppeal,
  getMatter,
  listCommittees,
  listMatters,
  openToMember,
  proposeChange,
  raiseMatter,
  attachmentLink,
  readersFor,
  readStageLimits,
  requestConciliation,
  serveMatter,
  setHelpdeskClockOverride,
  withdrawMatter,
  ATTACHMENT_PREFIX,
  CONFIDENTIAL_NOTICE,
  POSH_DEFAULTS,
} from './index';
import {
  addEmployeeLogin,
  addLogin,
  createTeamFixture,
  grantRole,
  seatMember,
  seedHelpdeskForTest,
  type TeamFixture,
} from './testing';

/*
 * The restricted-case mechanism, proved for a complaint of sexual harassment and for a grievance:
 * what each kind of person can and cannot read, asked of the database itself (a session of the
 * application's own role with the user set, a raw query: no service in between) and then through
 * the services. A matter's readers are its parties and the current members of its committee, minus
 * anyone named or in conflict; HR, the administrator, managers, payroll and everyone else see nothing.
 */

const gate = await databaseTestGate();
const at = (date: string, hhmm = '10:30') => new Date(`${date}T${hhmm}:00+05:30`);
let clock = at('2026-12-10');

describe.skipIf(!gate.available)('restricted matters (database)', () => {
  let t: SeededTestDatabase;
  let team: TeamFixture;
  let asha: Actor; // raises the complaint
  let bala: Actor; // the person complained about
  let lead: Actor; // asha's and bala's manager
  let chetan: Actor; // an unrelated colleague
  let admin: Actor;
  let hr: Actor;
  let payroll: Actor;
  let director: Actor;
  let chair: Actor;
  let memberA: Actor;
  let memberB: Actor; // named in the complaint
  let external: Actor;
  let newcomer: Actor;
  let rival: Actor; // a second person complained about
  let third: Actor; // one more, served in a test of the database's own time
  let drifter: Actor; // proposed to a committee only to try the database's rules
  let two = ''; // a matter naming two respondents
  let posh = '';
  let attachment = '';
  const objects = createMemoryObjectStore();
  const db = (): Database => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const uid = (a: Actor) => a.userId!;
  const code = async (promise: PromiseLike<unknown>): Promise<string | null> => {
    try {
      await promise;
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? (error as Error).message;
    }
  };
  const refusedByDatabase = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };

  const rawAppealBy = (s: ScopedSession, author: string) =>
    s.tx.insert(caseEntries).values({
      orgId: t.orgId,
      caseId: posh,
      kind: 'appeal',
      audience: 'respondent',
      recipientUserId: author,
      authorUserId: author,
      body: 'An appeal.',
    });

  /** A raw session of the application's own role with this user set: what a scoped transaction is, nothing more. */
  const asUser = <R>(userId: string, work: (q: (text: string) => Promise<number>) => Promise<R>) =>
    db().transaction(async (tx) => {
      await tx.execute(
        sql`select set_config('app.org_id', ${t.orgId}, true), set_config('app.user_id', ${userId}, true)`,
      );
      await tx.execute(sql`set local role solarhr_app`);
      return work(async (text) => {
        const result = await tx.execute<{ n: number }>(
          sql.raw(`select count(*)::int as n ${text}`),
        );
        return result.rows[0]!.n;
      });
    });
  const seen = (userId: string) =>
    asUser(userId, async (q) => ({
      cases: await q('from confidential_cases'),
      state: await q('from case_state'),
      parties: await q('from case_parties'),
      entries: await q('from case_entries'),
      attachments: await q('from case_attachments'),
      conflicts: await q('from case_conflicts'),
      grants: await q('from case_access_grants'),
      audit: await q(`from audit_log where entity_type like 'confidential.%'`),
    }));
  const NOTHING = {
    cases: 0,
    state: 0,
    parties: 0,
    entries: 0,
    attachments: 0,
    conflicts: 0,
    grants: 0,
    audit: 0,
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    setObjectStore(objects);
    await seedHelpdeskForTest(t);
    setHelpdeskClockOverride(() => clock);
    team = await createTeamFixture(db(), t.orgId, { prefix: 'HLP', joinerStart: '2026-10-12' });
    const login = (key: keyof TeamFixture['persons'], roleKey: string) =>
      addEmployeeLogin(t, { name: team.names[key], personId: team.persons[key], roleKey });
    director = await login('director', 'director');
    lead = await login('lead', 'hiring_manager');
    asha = await login('asha', 'employee');
    bala = await login('bala', 'employee');
    chetan = await login('chetan', 'employee');
    admin = await t.actor('admin');
    hr = await t.actor('hradmin');
    await grantRole(t, 'employee', 'employee');
    payroll = await t.actor('payroll');
    chair = await addLogin(t, { name: 'Chairperson Demo-Committee', roleKey: 'employee' });
    memberA = await addLogin(t, { name: 'Member A Demo-Committee', roleKey: 'employee' });
    memberB = await addLogin(t, { name: 'Member B Demo-Committee', roleKey: 'employee' });
    external = await addLogin(t, { name: 'Outside Demo-Member', roleKey: 'external_member' });
    newcomer = await addLogin(t, { name: 'Newcomer Demo-Committee', roleKey: 'employee' });
    rival = await addLogin(t, { name: 'Rival Demo-Respondent', roleKey: 'employee' });
    third = await addLogin(t, { name: 'Third Demo-Respondent', roleKey: 'employee' });
    drifter = await addLogin(t, { name: 'Drifter Demo-Committee', roleKey: 'employee' });
    const by = { proposedBy: uid(admin), decidedBy: uid(hr) };
    await seatMember(t, { kind: 'posh', userId: uid(chair), role: 'presiding', ...by });
    await seatMember(t, { kind: 'posh', userId: uid(memberA), role: 'member', ...by });
    await seatMember(t, { kind: 'posh', userId: uid(memberB), role: 'member', ...by });
    await seatMember(t, { kind: 'posh', userId: uid(external), role: 'external', ...by });
    await seatMember(t, { kind: 'grievance', userId: uid(chair), role: 'presiding', ...by });
    await seatMember(t, { kind: 'grievance', userId: uid(lead), role: 'member', ...by });
    await seatMember(t, { kind: 'grievance', userId: uid(memberA), role: 'member', ...by });
  }, 300_000);

  afterAll(async () => {
    setHelpdeskClockOverride(null);
    setObjectStore(undefined);
    await t?.drop();
  });

  describe('a complaint of sexual harassment', () => {
    it('shows the person, by name, who will be able to read it before they submit', async () => {
      const preview = await as(asha, (s) =>
        readersFor(s, {
          kind: 'posh',
          respondents: [uid(bala)],
          named: [uid(memberB)],
          aboutManager: false,
        }),
      );
      expect(preview.readers.map((r) => r.name).sort()).toEqual(
        ['Chairperson Demo-Committee', 'Member A Demo-Committee', 'Outside Demo-Member'].sort(),
      );
      expect(preview.excluded.map((r) => [r.name, r.reason])).toEqual([
        ['Member B Demo-Committee', 'named'],
      ]);
      expect(preview.presidingNamed).toBe(false);
    });

    it('is raised, with the same readers as were shown', async () => {
      const raised = await as(asha, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'What happened is written here, in my own words.',
          incidentOn: '2026-11-20',
          respondents: [uid(bala)],
          named: [uid(memberB)],
          aboutManager: false,
        }),
      );
      posh = raised.id;
      expect(raised.readers.map((r) => r.name).sort()).toEqual(
        ['Chairperson Demo-Committee', 'Member A Demo-Committee', 'Outside Demo-Member'].sort(),
      );
      await as(chair, (s) =>
        addEntry(s, { matterId: posh, kind: 'note', body: 'Committee only: first thoughts.' }),
      );
    });

    it('is visible in the database to its parties and committee only, before it is served', async () => {
      expect(await seen(uid(asha))).toEqual({
        ...NOTHING,
        cases: 1,
        state: 1,
        parties: 1, // only her own row: who else is named is the committee's to see
        entries: 2,
        audit: 1,
      });
      for (const reader of [chair, memberA, external]) {
        const rows = await seen(uid(reader));
        expect(rows.cases).toBe(1);
        expect(rows.state).toBe(1);
        expect(rows.parties).toBe(3);
        expect(rows.entries).toBe(3);
        expect(rows.audit).toBeGreaterThanOrEqual(2);
      }
      // The person complained about, before service: not a trace.
      expect(await seen(uid(bala))).toEqual(NOTHING);
      // Named in the complaint though a member: excluded.
      expect(await seen(uid(memberB))).toEqual(NOTHING);
      // Everyone else, whatever they hold: HR, the administrator, payroll, the manager of both parties,
      // a director, an unrelated colleague and a member who joins later.
      for (const other of [hr, admin, payroll, lead, director, chetan, newcomer]) {
        expect(await seen(uid(other))).toEqual(NOTHING);
      }
    });

    it('is served on the person complained about, who then reads only what was served', async () => {
      await as(chair, (s) =>
        serveMatter(s, {
          matterId: posh,
          respondentUserId: uid(bala),
          notice: 'A complaint has been made against you. This is the notice and the statement.',
        }),
      );
      expect(await seen(uid(bala))).toEqual({ ...NOTHING, cases: 1, parties: 1, entries: 1 });
      const detail = await as(bala, (s) => getMatter(s, posh));
      expect(detail.viewer).toBe('respondent');
      expect(detail.stage).toBeNull();
      expect(detail.readers).toBeNull();
      expect(detail.entries.map((e) => e.kind)).toEqual(['notice']);
      expect(JSON.stringify(detail)).not.toContain('own words');
      expect(JSON.stringify(detail)).not.toContain('first thoughts');
      // They may reply, and the committee reads it.
      await as(bala, (s) =>
        addEntry(s, { matterId: posh, kind: 'reply', body: 'My reply to the notice.' }),
      );
      const committee = await as(chair, (s) => getMatter(s, posh));
      expect(committee.entries.map((e) => e.kind)).toContain('reply');
      const complainant = await as(asha, (s) => getMatter(s, posh));
      expect(complainant.entries.map((e) => e.body).join(' ')).not.toContain('My reply');
      // Everyone else still sees nothing.
      for (const other of [hr, admin, payroll, lead, director, chetan, memberB]) {
        expect(await seen(uid(other))).toEqual(NOTHING);
      }
    });

    it('does not exist for anyone else: not found, the same as a matter that was never raised', async () => {
      const never = '0b9a5c5e-0000-4000-8000-000000000001';
      const expected = await code(as(hr, (s) => getMatter(s, never)));
      expect(expected).toBe('errors.confidential.notFound');
      for (const other of [hr, admin, payroll, lead, director, chetan, memberB, newcomer]) {
        expect(await code(as(other, (s) => getMatter(s, posh)))).toBe(expected);
        expect(await as(other, (s) => listMatters(s))).toEqual([]);
        expect(
          await code(
            as(other, (s) => addEntry(s, { matterId: posh, kind: 'note', body: 'Let me in.' })),
          ),
        ).toBe(expected);
        expect(
          await code(as(other, (s) => advanceStage(s, { matterId: posh, to: 'acknowledged' }))),
        ).toBe(expected);
        expect(
          await code(
            as(other, (s) =>
              serveMatter(s, { matterId: posh, respondentUserId: uid(bala), notice: 'No.' }),
            ),
          ),
        ).toBe(expected);
      }
      // The complainant, the committee and the served respondent each see exactly this one.
      for (const party of [asha, chair, memberA, external, bala]) {
        expect((await as(party, (s) => listMatters(s))).map((m) => m.id)).toEqual([posh]);
      }
    });

    it('cannot be written to from outside: the database refuses a row of an unrelated user', async () => {
      const refusal = await refusedByDatabase(
        as(hr, (s) =>
          s.tx.insert(caseEntries).values({
            orgId: t.orgId,
            caseId: posh,
            kind: 'note',
            audience: 'committee',
            authorUserId: uid(hr),
            body: 'HR writes here.',
          }),
        ),
      );
      expect(refusal).toMatch(/row-level security/i);
      // Even a reader may not write an entry in someone else's name or edit or delete one.
      const forged = await refusedByDatabase(
        as(chair, (s) =>
          s.tx.insert(caseEntries).values({
            orgId: t.orgId,
            caseId: posh,
            kind: 'note',
            audience: 'committee',
            authorUserId: uid(memberA),
            body: 'Forged.',
          }),
        ),
      );
      expect(forged).toMatch(/row-level security/i);
      const edit = await refusedByDatabase(
        as(chair, (s) => s.tx.execute(sql`update case_entries set body = 'changed'`)),
      );
      expect(edit).toMatch(/permission denied|append-only/i);
      const del = await refusedByDatabase(
        as(chair, (s) => s.tx.execute(sql`delete from case_entries`)),
      );
      expect(del).toMatch(/permission denied|append-only/i);
    });

    it('fails closed: with nobody signed in every restricted table is empty and refuses every write', async () => {
      const nobody = <R>(
        work: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<R>,
      ) =>
        db().transaction(async (tx) => {
          await tx.execute(
            sql`select set_config('app.org_id', ${t.orgId}, true), set_config('app.user_id', '', true)`,
          );
          await tx.execute(sql`set local role solarhr_app`);
          return work(tx);
        });
      for (const table of [
        'confidential_cases',
        'case_state',
        'case_parties',
        'case_entries',
        'case_attachments',
        'case_conflicts',
        'case_access_grants',
      ]) {
        const n = await nobody(async (tx) => {
          const r = await tx.execute<{ n: number }>(
            sql.raw(`select count(*)::int as n from ${table}`),
          );
          return r.rows[0]!.n;
        });
        expect(n, table).toBe(0);
      }
      const audit = await nobody(async (tx) => {
        const r = await tx.execute<{ n: number }>(
          sql.raw(
            `select count(*)::int as n from audit_log where entity_type like 'confidential.%'`,
          ),
        );
        return r.rows[0]!.n;
      });
      expect(audit).toBe(0);
      const refused = async (statement: string) =>
        refusedByDatabase(nobody((tx) => tx.execute(sql.raw(statement))));
      const ghost = '00000000-0000-4000-8000-0000000000aa';
      const [committee] = await db()
        .select({ id: committees.id })
        .from(committees)
        .where(eq(committees.kind, 'posh'));
      expect(
        await refused(
          `insert into confidential_cases (id, org_id, committee_id, kind, reference) values ('${ghost}', '${t.orgId}', '${committee!.id}', 'posh', 'IC-ZZZZ-ZZZZ')`,
        ),
      ).toMatch(/row-level security/i);
      expect(
        await refused(
          `insert into case_parties (org_id, case_id, user_id, role) values ('${t.orgId}', '${posh}', '${uid(chetan)}', 'complainant')`,
        ),
      ).toMatch(/row-level security/i);
      expect(
        await refused(
          `insert into case_entries (org_id, case_id, kind, audience, author_user_id, body) values ('${t.orgId}', '${posh}', 'note', 'committee', '${uid(chair)}', 'x')`,
        ),
      ).toMatch(/row-level security/i);
    });

    it('refuses writes that are not the writer’s to make, at the database', async () => {
      const entry =
        (caseId: string, author: Actor, kind: string, audience: string) => (s: ScopedSession) =>
          s.tx.insert(caseEntries).values({
            orgId: t.orgId,
            caseId,
            kind,
            audience: audience as 'committee',
            recipientUserId: audience === 'respondent' ? uid(author) : null,
            authorUserId: uid(author),
            body: 'A forged line.',
          });
      const rls = /row-level security/i;
      // A complainant cannot write to the committee's side, forge a decision, or write into another matter.
      expect(await refusedByDatabase(as(asha, entry(posh, asha, 'note', 'committee')))).toMatch(
        rls,
      );
      expect(
        await refusedByDatabase(as(asha, entry(posh, asha, 'decision', 'complainant'))),
      ).toMatch(rls);
      expect(
        await refusedByDatabase(as(asha, entry(posh, asha, 'statement', 'respondent'))),
      ).toMatch(rls);
      const other = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'A different person’s matter.',
          incidentOn: '2026-12-05',
          respondents: [],
          named: [],
          aboutManager: false,
        }),
      );
      expect(
        await refusedByDatabase(as(asha, entry(other.id, asha, 'statement', 'complainant'))),
      ).toMatch(rls);
      // The person complained about cannot write before service, nor to the committee's side after it.
      const stranger = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'A matter naming the other colleague, not served.',
          incidentOn: '2026-12-05',
          respondents: [uid(lead)],
          named: [],
          aboutManager: false,
        }),
      );
      expect(
        await refusedByDatabase(as(lead, entry(stranger.id, lead, 'reply', 'respondent'))),
      ).toMatch(rls);
      expect(await refusedByDatabase(as(bala, entry(posh, bala, 'reply', 'committee')))).toMatch(
        rls,
      );
      expect(await refusedByDatabase(as(bala, entry(posh, bala, 'note', 'respondent')))).toMatch(
        rls,
      );
      // Someone with no part cannot insert anything into a matter, a party row, a state or a conflict.
      for (const outsider of [hr, admin, chetan, lead]) {
        expect(
          await refusedByDatabase(as(outsider, entry(posh, outsider, 'statement', 'complainant'))),
        ).toMatch(rls);
        expect(
          await refusedByDatabase(
            as(outsider, (s) =>
              s.tx.insert(caseParties).values({
                orgId: t.orgId,
                caseId: posh,
                userId: uid(outsider),
                role: 'complainant',
              }),
            ),
          ),
        ).toMatch(rls);
        expect(
          await refusedByDatabase(
            as(outsider, (s) =>
              s.tx
                .insert(caseParties)
                .values({ orgId: t.orgId, caseId: posh, userId: uid(admin), role: 'named' }),
            ),
          ),
        ).toMatch(rls);
        expect(
          await refusedByDatabase(
            as(outsider, (s) =>
              s.tx.insert(caseState).values({
                caseId: posh,
                orgId: t.orgId,
                stage: 'closed',
                stageStartedOn: '2026-12-10',
                raisedOn: '2026-12-10',
              }),
            ),
          ),
        ).toMatch(/row-level security|duplicate key/i);
        expect(
          await refusedByDatabase(
            as(outsider, (s) =>
              s.tx
                .insert(caseConflicts)
                .values({ orgId: t.orgId, caseId: posh, userId: uid(outsider), reason: 'No.' }),
            ),
          ),
        ).toMatch(rls);
      }
      // A header can be started by anyone but nobody can take a seat in someone else's.
      expect(
        await refusedByDatabase(
          as(chetan, (s) =>
            s.tx
              .insert(caseParties)
              .values({ orgId: t.orgId, caseId: posh, userId: uid(chetan), role: 'complainant' }),
          ),
        ),
      ).toMatch(rls);
      // The state of a matter is never read by the person complained about.
      expect(await as(bala, (s) => s.tx.select().from(caseState))).toEqual([]);
    });

    it('lets the person complained about appeal once a decision is served on them, and only once', async () => {
      const rls = /row-level security/i;
      const rawAppeal = (s: ScopedSession) =>
        s.tx.insert(caseEntries).values({
          orgId: t.orgId,
          caseId: posh,
          kind: 'appeal',
          audience: 'respondent',
          recipientUserId: uid(bala),
          authorUserId: uid(bala),
          body: 'An appeal.',
        });
      // Not before a decision has been served on them.
      expect(await refusedByDatabase(as(bala, rawAppeal))).toMatch(rls);
      expect(
        await code(
          as(bala, (s) => fileRespondentAppeal(s, { matterId: posh, words: 'I appeal.' })),
        ),
      ).toBe('errors.confidential.noDecisionServed');
      // A decision for the person who raised it only is not served on them.
      await as(chair, (s) =>
        addEntry(s, {
          matterId: posh,
          kind: 'decision',
          body: 'Decision A.',
          audience: 'complainant',
        }),
      );
      expect(await refusedByDatabase(as(bala, rawAppeal))).toMatch(rls);
      // Served on them: they may, once.
      await as(chair, (s) =>
        addEntry(s, {
          matterId: posh,
          kind: 'decision',
          body: 'Decision B.',
          audience: 'respondent',
        }),
      );
      expect((await as(bala, (s) => getMatter(s, posh))).can.respondentAppeal).toBe(true);
      await as(bala, (s) =>
        fileRespondentAppeal(s, { matterId: posh, words: 'I appeal the decision.' }),
      );
      expect((await as(bala, (s) => getMatter(s, posh))).can.respondentAppeal).toBe(false);
      expect(
        await code(as(bala, (s) => fileRespondentAppeal(s, { matterId: posh, words: 'Again.' }))),
      ).toBe('errors.confidential.alreadyAppealed');
      expect(await refusedByDatabase(as(bala, rawAppeal))).toMatch(rls);
      // The committee reads it and may record one for either party; nobody else can write one.
      expect((await as(chair, (s) => getMatter(s, posh))).entries.map((e) => e.kind)).toContain(
        'appeal',
      );
      await as(chair, (s) =>
        addEntry(s, {
          matterId: posh,
          kind: 'appeal',
          body: 'Recorded for the complainant.',
          audience: 'complainant',
        }),
      );
      expect(await refusedByDatabase(as(hr, (s) => rawAppealBy(s, uid(hr))))).toMatch(rls);
      // The stage does not move until the committee moves it, and only for a matter that is closed.
      expect(await code(as(chair, (s) => advanceStage(s, { matterId: posh, to: 'appeal' })))).toBe(
        'errors.confidential.stageNotAllowed',
      );
    });

    it('keeps two people complained about in one matter apart: each reads only what is addressed to them', async () => {
      const rls = /row-level security/i;
      const raised = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'A matter naming two people.',
          incidentOn: '2026-12-05',
          respondents: [uid(bala), uid(rival)],
          named: [],
          aboutManager: false,
        }),
      );
      two = raised.id;
      const note = (to: Actor, caseId: string) => (s: ScopedSession) =>
        s.tx.insert(caseEntries).values({
          orgId: t.orgId,
          caseId,
          kind: 'notice',
          audience: 'respondent',
          recipientUserId: uid(to),
          authorUserId: uid(chair),
          body: 'Written too early.',
        });
      // Nothing can be addressed to a person the matter has not been served on: not by the service, not by the database.
      expect(
        await code(
          as(chair, (s) =>
            addEntry(s, {
              matterId: two,
              kind: 'notice',
              body: 'Early.',
              audience: 'respondent',
              recipientUserId: uid(bala),
            }),
          ),
        ),
      ).toBe('errors.confidential.notServed');
      expect(await refusedByDatabase(as(chair, note(bala, two)))).toMatch(rls);
      for (const who of [bala, rival]) {
        await as(chair, (s) =>
          serveMatter(s, {
            matterId: two,
            respondentUserId: uid(who),
            notice: `Notice for ${who === bala ? 'the first' : 'the second'} person.`,
          }),
        );
      }
      await as(chair, (s) =>
        addEntry(s, {
          matterId: two,
          kind: 'decision',
          body: 'Decision for the first only.',
          audience: 'respondent',
          recipientUserId: uid(bala),
        }),
      );
      // A decision for both sides is two entries, written together.
      await as(chair, (s) =>
        addEntry(s, {
          matterId: two,
          kind: 'decision',
          body: 'Decision for both sides.',
          audience: 'both',
          recipientUserId: uid(rival),
        }),
      );
      await as(bala, (s) =>
        addEntry(s, { matterId: two, kind: 'reply', body: 'The first person replies.' }),
      );
      const words = async (who: Actor) =>
        (await as(who, (s) => getMatter(s, two))).entries.map((e) => e.body).join(' | ');
      const first = await words(bala);
      expect(first).toContain('Notice for the first person.');
      expect(first).toContain('Decision for the first only.');
      expect(first).toContain('The first person replies.');
      expect(first).not.toContain('second');
      expect(first).not.toContain('Decision for both sides.');
      const second = await words(rival);
      expect(second).toContain('Notice for the second person.');
      expect(second).toContain('Decision for both sides.');
      expect(second).not.toContain('first');
      expect(second).not.toContain('replies');
      // The person who raised it reads what is addressed to them (the complainant's copy of a decision), not the notices.
      const raiser = await words(chetan);
      expect(raiser).toContain('Decision for both sides.');
      expect(raiser).not.toContain('Notice for');
      const committee = await words(chair);
      expect(committee).toContain('Notice for the first person.');
      expect(committee).toContain('Notice for the second person.');
      // The same at the database, as the application's own role.
      const inTwo = (who: Actor) =>
        asUser(uid(who), (q) => q(`from case_entries where case_id = '${two}'`));
      expect(await inTwo(bala)).toBe(3);
      expect(await inTwo(rival)).toBe(2);
      // One cannot write in the other's name, nor to the other.
      const as1 = (author: Actor, to: Actor) => (s: ScopedSession) =>
        s.tx.insert(caseEntries).values({
          orgId: t.orgId,
          caseId: two,
          kind: 'reply',
          audience: 'respondent',
          recipientUserId: uid(to),
          authorUserId: uid(author),
          body: 'Forged.',
        });
      expect(await refusedByDatabase(as(bala, as1(bala, rival)))).toMatch(rls);
      expect(await refusedByDatabase(as(bala, as1(rival, bala)))).toMatch(rls);
      // What was written before the service is not read at the service: an entry dated before it stays hidden.
      await db()
        .insert(caseEntries)
        .values({
          orgId: t.orgId,
          caseId: two,
          kind: 'notice',
          audience: 'respondent',
          recipientUserId: uid(bala),
          authorUserId: uid(chair),
          body: 'Written before service.',
          createdAt: new Date('2020-01-01T00:00:00Z'),
        });
      expect(await inTwo(bala)).toBe(3);
      expect(await words(bala)).not.toContain('Written before service.');
      expect(await words(chair)).toContain('Written before service.');
    });

    it('tells the committee when a person complained about writes, without showing them who the committee is', async () => {
      const [latest] = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.userId, uid(chair)))
        .orderBy(desc(notifications.createdAt))
        .limit(1);
      expect(latest!.title).toBe(CONFIDENTIAL_NOTICE.title);
      expect(latest!.body).toBe(CONFIDENTIAL_NOTICE.body);
      const before = (
        await db()
          .select()
          .from(notifications)
          .where(eq(notifications.userId, uid(external)))
      ).length;
      await as(rival, (s) =>
        addEntry(s, { matterId: two, kind: 'reply', body: 'The second person replies.' }),
      );
      const after = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.userId, uid(external)));
      expect(after.length).toBe(before + 1);
      // The roster is not the respondent's to read, by any route.
      expect(
        (await as(rival, (s) => s.tx.execute(sql`select * from conf_reader_ids(${two}::uuid)`)))
          .rows,
      ).toEqual([]);
      expect(
        await refusedByDatabase(
          as(rival, (s) => s.tx.execute(sql`select * from conf_readers_of(${two}::uuid)`)),
        ),
      ).toMatch(/permission denied/i);
      // Nobody who holds a case id learns anything about it from the helper functions.
      const probe = await as(director, (s) =>
        s.tx.execute<{ a: boolean; b: boolean }>(
          sql`select conf_decision_served(${two}::uuid) as a, conf_case_open(${two}::uuid) as b`,
        ),
      );
      expect(probe.rows[0]).toEqual({ a: false, b: false });
    });

    it('refuses what a party may not do, at the database, though the service would not let them either', async () => {
      const rls = /row-level security/i;
      // The person who raised a matter cannot add someone already served, or move the stage as they like.
      expect(
        await refusedByDatabase(
          as(chetan, (s) =>
            s.tx.insert(caseParties).values({
              orgId: t.orgId,
              caseId: two,
              userId: uid(payroll),
              role: 'respondent',
              servedAt: new Date(),
              servedBy: uid(chetan),
            }),
          ),
        ),
      ).toMatch(rls);
      expect(
        await refusedByDatabase(
          as(chetan, (s) =>
            s.tx.update(caseState).set({ stage: 'closed' }).where(eq(caseState.caseId, two)),
          ),
        ),
      ).toMatch(/only withdraw a grievance or appeal once/i);
      expect(
        await refusedByDatabase(
          as(chetan, (s) =>
            s.tx.update(caseState).set({ appealUsed: true }).where(eq(caseState.caseId, two)),
          ),
        ),
      ).toMatch(/only withdraw a grievance or appeal once/i);
      expect(
        await refusedByDatabase(
          as(chetan, (s) =>
            s.tx.update(caseState).set({ escalatedFor: 'x' }).where(eq(caseState.caseId, two)),
          ),
        ),
      ).toMatch(/sweep/i);
      // Only whoever holds the presiding member's powers opens a matter to a later member: the external member reads it, not that.
      expect(
        await refusedByDatabase(
          as(external, (s) =>
            s.tx.insert(caseAccessGrants).values({
              orgId: t.orgId,
              caseId: two,
              userId: uid(drifter),
              reason: 'Let in.',
              grantedBy: uid(external),
            }),
          ),
        ),
      ).toMatch(rls);
      // Someone with no part cannot change a state or a party row: it is not theirs to see, so nothing is updated.
      expect(
        await as(hr, (s) =>
          s.tx
            .update(caseState)
            .set({ stage: 'closed' })
            .where(eq(caseState.caseId, two))
            .returning(),
        ),
      ).toEqual([]);
      expect(
        await as(hr, (s) =>
          s.tx
            .update(caseParties)
            .set({ servedAt: new Date() })
            .where(eq(caseParties.caseId, two))
            .returning(),
        ),
      ).toEqual([]);
      expect(
        await as(chetan, (s) =>
          s.tx
            .update(caseParties)
            .set({ servedAt: new Date() })
            .where(eq(caseParties.caseId, two))
            .returning(),
        ),
      ).toEqual([]);
    });

    it('gives the time of an entry and of service itself: the application role cannot supply either', async () => {
      const dated = (createdAt: Date) => (s: ScopedSession) =>
        s.tx.insert(caseEntries).values({
          orgId: t.orgId,
          caseId: two,
          kind: 'note',
          audience: 'committee',
          authorUserId: uid(chair),
          body: 'A dated note.',
          createdAt,
        });
      expect(await refusedByDatabase(as(chair, dated(new Date('2020-01-01T00:00:00Z'))))).toMatch(
        /database's own/i,
      );
      expect(await refusedByDatabase(as(chair, dated(new Date('2099-01-01T00:00:00Z'))))).toMatch(
        /database's own/i,
      );
      // Service is the database's time too: a back-dated service would open what was written before it.
      const raised = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'A matter naming one more person.',
          incidentOn: '2026-12-05',
          respondents: [uid(third)],
          named: [],
          aboutManager: false,
        }),
      );
      expect(
        await refusedByDatabase(
          as(chair, (s) =>
            s.tx
              .update(caseParties)
              .set({ servedAt: new Date('2020-01-01T00:00:00Z'), servedBy: uid(chair) })
              .where(eq(caseParties.caseId, raised.id)),
          ),
        ),
      ).toMatch(/a matter is served now/i);
      // Written in the same transaction as the service, a notice is read; the service the committee makes is real.
      await as(chair, (s) =>
        serveMatter(s, {
          matterId: raised.id,
          respondentUserId: uid(third),
          notice: 'Served now.',
        }),
      );
      expect((await as(third, (s) => getMatter(s, raised.id))).entries.map((e) => e.body)).toEqual([
        'Served now.',
      ]);
    });

    it('does not let a served person write to a grievance that has been withdrawn', async () => {
      const raised = await as(asha, (s) =>
        raiseMatter(s, {
          kind: 'grievance',
          words: 'A grievance I will take back.',
          respondents: [uid(bala)],
          // The manager and a member sit in the grievance committee; only the presiding member reads this one.
          named: [uid(lead), uid(memberA)],
          aboutManager: false,
        }),
      );
      await as(chair, (s) =>
        serveMatter(s, { matterId: raised.id, respondentUserId: uid(bala), notice: 'Served.' }),
      );
      await as(bala, (s) =>
        addEntry(s, { matterId: raised.id, kind: 'reply', body: 'Before it is withdrawn.' }),
      );
      await as(asha, (s) => withdrawMatter(s, raised.id));
      const forgedReply = (s: ScopedSession) =>
        s.tx.insert(caseEntries).values({
          orgId: t.orgId,
          caseId: raised.id,
          kind: 'reply',
          audience: 'respondent',
          recipientUserId: uid(bala),
          authorUserId: uid(bala),
          body: 'After it is withdrawn.',
        });
      expect(await refusedByDatabase(as(bala, forgedReply))).toMatch(/row-level security/i);
      expect(
        await refusedByDatabase(
          as(bala, (s) =>
            s.tx.insert(caseAttachments).values({
              orgId: t.orgId,
              caseId: raised.id,
              audience: 'respondent',
              recipientUserId: uid(bala),
              authorUserId: uid(bala),
              fileName: 'late.txt',
              mediaType: 'text/plain',
              sizeBytes: 1,
              sha256: 'x',
              storageKey: 'x',
            }),
          ),
        ),
      ).toMatch(/row-level security/i);
    });

    it('keeps attachments inside the matter: readable only through it, by those who may read it', async () => {
      const [before] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(documents);
      attachment = await as(asha, (s) =>
        addAttachment(s, {
          matterId: posh,
          fileName: 'message.txt',
          bytes: Buffer.from('a message'),
        }),
      );
      expect((await seen(uid(chair))).attachments).toBe(1);
      expect((await seen(uid(bala))).attachments).toBe(0);
      expect(await seen(uid(hr))).toEqual(NOTHING);
      // A short-lived link, issued only after the row was read for this person; the key is random.
      const link = await as(chair, (s) => attachmentLink(s, attachment));
      expect(link.fileName).toBe('message.txt');
      expect(link.expiresInSeconds).toBeLessThanOrEqual(120);
      const decoded = decodeURIComponent(link.url);
      expect(decoded).toContain(ATTACHMENT_PREFIX);
      expect(decoded).not.toContain(posh);
      expect(decoded).not.toContain('message');
      for (const key of objects.objects.keys()) {
        expect(key.startsWith(ATTACHMENT_PREFIX)).toBe(true);
        expect(key).not.toContain(posh);
        expect(key).not.toContain('message');
      }
      expect(await code(as(hr, (s) => attachmentLink(s, attachment)))).toBe(
        'errors.confidential.notFound',
      );
      expect(await code(as(bala, (s) => attachmentLink(s, attachment)))).toBe(
        'errors.confidential.notFound',
      );
      // No document of the documents module was made: nothing to list, search or export there.
      const [after] = await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(documents);
      expect(after!.n).toBe(before!.n);
    });

    it('notifies with one fixed sentence and nothing that identifies the matter', async () => {
      const rows = await db()
        .select()
        .from(notifications)
        .where(eq(notifications.eventKey, 'helpdesk.confidential.update'));
      expect(rows.length).toBeGreaterThan(0);
      const text = JSON.stringify(rows);
      expect(new Set(rows.map((r) => r.title))).toEqual(
        new Set(['An update in a confidential matter']),
      );
      expect(new Set(rows.map((r) => r.body))).toEqual(
        new Set([
          'There is an update in a confidential matter. Open the confidential area to read it.',
        ]),
      );
      expect(text).not.toContain(posh);
      expect(text).not.toContain('own words');
      expect(
        rows.every(
          (r) => JSON.stringify(r.link) === JSON.stringify({ path: '/staff/confidential' }),
        ),
      ).toBe(true);
      // Not HR, not the administrator, not a manager, not the unrelated: only those with a part.
      const recipients = new Set(rows.map((r) => r.userId));
      for (const other of [hr, admin, payroll, lead, director]) {
        expect(recipients.has(uid(other))).toBe(false);
      }
      const deliveries = await db()
        .select()
        .from(notificationDeliveries)
        .where(eq(notificationDeliveries.eventKey, 'helpdesk.confidential.update'));
      expect(JSON.stringify(deliveries)).not.toContain('own words');
    });

    it('writes its audit entries for integrity but lets only the committee read them', async () => {
      const own = await asUser(uid(asha), (q) =>
        q(`from audit_log where entity_type like 'confidential.%'`),
      );
      // Only entries she wrote herself, and some of them; none by the committee or anyone else.
      expect(own).toBeGreaterThan(0);
      expect(
        await asUser(uid(asha), (q) =>
          q(
            `from audit_log where entity_type like 'confidential.%' and actor_user_id <> '${uid(asha)}'`,
          ),
        ),
      ).toBe(0);
      expect((await seen(uid(chair))).audit).toBeGreaterThanOrEqual(4);
      // HR holds core.audit.read: still not a row, through the general audit reader either.
      expect(await asUser(uid(hr), (q) => q(`from audit_log where entity_id = '${posh}'`))).toBe(0);
      expect(await asUser(uid(admin), (q) => q(`from audit_log where entity_id = '${posh}'`))).toBe(
        0,
      );
      expect(
        await asUser(uid(hr), (q) => q(`from audit_log where action like 'confidential.%'`)),
      ).toBe(0);
    });

    it('proves the audit query could return confidential rows: with the policy off, HR would read them', async () => {
      const ask = `from audit_log where entity_type like 'confidential.%'`;
      expect(await asUser(uid(chair), (q) => q(ask))).toBeGreaterThan(0);
      const without = await db()
        .transaction(async (tx) => {
          await tx.execute(sql`drop policy confidential_audit on audit_log`);
          await tx.execute(
            sql`select set_config('app.org_id', ${t.orgId}, true), set_config('app.user_id', ${uid(hr)}, true)`,
          );
          await tx.execute(sql`set local role solarhr_app`);
          const r = await tx.execute<{ n: number }>(sql.raw(`select count(*)::int as n ${ask}`));
          // Put everything back: this is a control, not a change.
          throw Object.assign(new Error('rollback'), { n: r.rows[0]!.n });
        })
        .catch((e: { n?: number; message: string }) => {
          if (e.message !== 'rollback') throw e;
          return e.n ?? -1;
        });
      expect(without).toBeGreaterThan(0);
      expect(await asUser(uid(hr), (q) => q(ask))).toBe(0);
    });

    it('shows no confidential audit entry to HR, the administrator or an audit reader, through any read', async () => {
      for (const who of [hr, admin]) {
        expect(
          await asUser(uid(who), (q) =>
            q(
              `from audit_log where entity_type like 'confidential.%' or action like 'confidential.%'`,
            ),
          ),
        ).toBe(0);
        expect(
          await as(who, (s) => s.tx.select().from(auditLog).where(eq(auditLog.entityId, posh))),
        ).toEqual([]);
      }
      // The general audit screen's read (the activity of one record) and the person-activity read.
      await db()
        .insert(rolePermissions)
        .values(
          ['people.profile.read', 'people.activity.read'].map((permission) => ({
            orgId: t.orgId,
            roleId: t.id('role:hr_admin'),
            permission,
          })),
        )
        .onConflictDoNothing();
      const reader = await t.actor('hradmin');
      const activity = await as(reader, (s) => s.activity(usersResource, uid(asha)));
      expect(activity.filter((r) => r.entityType.startsWith('confidential.'))).toEqual([]);
      const items = await as(reader, (s) => personActivity(s, team.persons.asha));
      expect(items.filter((i) => i.action.startsWith('confidential.'))).toEqual([]);
    });

    it('excludes a member who declares a conflict, from then on', async () => {
      await as(memberA, (s) =>
        declareConflict(s, { matterId: posh, reason: 'I know the person complained about.' }),
      );
      // Out of this matter, though still on the committee for the others.
      expect((await seen(uid(memberA))).conflicts).toBe(1);
      expect((await as(memberA, (s) => listMatters(s))).map((m) => m.id)).not.toContain(posh);
      expect(await code(as(memberA, (s) => getMatter(s, posh)))).toBe(
        'errors.confidential.notFound',
      );
      const view = await as(asha, (s) => getMatter(s, posh));
      expect(view.readers!.map((r) => r.name).sort()).toEqual(
        ['Chairperson Demo-Committee', 'Outside Demo-Member'].sort(),
      );
    });

    it('is not seen by a member who joins later, unless the presiding member opens it, with a reason', async () => {
      const proposed = await as(admin, (s) =>
        proposeChange(s, {
          committee: 'posh',
          change: 'add',
          userId: uid(newcomer),
          reason: 'Replacing a member who left.',
        }),
      );
      // Not a member until a second user approves.
      expect(
        (
          await as(asha, (s) =>
            readersFor(s, { kind: 'posh', respondents: [], named: [], aboutManager: false }),
          )
        ).readers.map((r) => r.userId),
      ).not.toContain(uid(newcomer));
      const [request] = await db()
        .select()
        .from(approvalRequests)
        .where(and(eq(approvalRequests.entityId, proposed)));
      expect(
        await code(
          as(admin, (s) => approveRequest(s, request!.id, { comment: null }, { now: clock })),
        ),
      ).not.toBeNull();
      await as(hr, (s) => approveRequest(s, request!.id, { comment: null }, { now: clock }));
      const committeesNow = await as(asha, (s) => listCommittees(s));
      expect(committeesNow.find((c) => c.kind === 'posh')!.members.map((m) => m.userId)).toContain(
        uid(newcomer),
      );
      // The matter began before they joined: nothing.
      expect(await seen(uid(newcomer))).toEqual(NOTHING);
      // Only the presiding member opens it, and with a reason.
      expect(
        await code(
          as(external, (s) =>
            openToMember(s, { matterId: posh, userId: uid(newcomer), reason: 'Please.' }),
          ),
        ),
      ).toBe('errors.confidential.presidingOnly');
      await as(chair, (s) =>
        openToMember(s, {
          matterId: posh,
          userId: uid(newcomer),
          reason: 'Needed for the inquiry.',
        }),
      );
      expect((await seen(uid(newcomer))).cases).toBe(1);
    });

    it('records that a matter naming the presiding member goes to the rest and says so', async () => {
      const raised = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'A second complaint, this one naming the chairperson.',
          incidentOn: '2026-12-01',
          respondents: [uid(chair)],
          named: [],
          aboutManager: false,
        }),
      );
      // The matter naming the chairperson is not theirs, though they read the others.
      const view = await as(memberB, (s) => getMatter(s, raised.id));
      expect(view.presidingNamed).toBe(true);
      expect(view.actingPresiding).toBe('Member A Demo-Committee');
      expect(await code(as(chair, (s) => getMatter(s, raised.id)))).toBe(
        'errors.confidential.notFound',
      );
    });
  });

  describe('a grievance about one’s own manager', () => {
    let grievance = '';
    it('never reaches the manager, though the manager sits on the committee', async () => {
      const preview = await as(asha, (s) =>
        readersFor(s, { kind: 'grievance', respondents: [], named: [], aboutManager: true }),
      );
      expect(preview.excluded.map((e) => [e.name, e.reason])).toEqual([
        [team.names.lead, 'manager'],
      ]);
      const raised = await as(asha, (s) =>
        raiseMatter(s, {
          kind: 'grievance',
          words: 'My manager has been assigning my work unfairly.',
          respondents: [],
          named: [],
          aboutManager: true,
        }),
      );
      grievance = raised.id;
      expect(await seen(uid(lead))).toEqual(NOTHING);
      expect(await code(as(lead, (s) => getMatter(s, grievance)))).toBe(
        'errors.confidential.notFound',
      );
      expect((await seen(uid(chair))).cases).toBeGreaterThanOrEqual(1);
      expect((await seen(uid(hr))).cases).toBe(0);
    });

    it('moves through its stages, can be withdrawn by the person, and never by anyone else', async () => {
      await as(chair, (s) => advanceStage(s, { matterId: grievance, to: 'acknowledged' }));
      expect(
        await code(as(chair, (s) => advanceStage(s, { matterId: grievance, to: 'closed' }))),
      ).toBe('errors.confidential.stageNotAllowed');
      expect(
        await code(as(chetan, (s) => advanceStage(s, { matterId: grievance, to: 'under_review' }))),
      ).toBe('errors.confidential.notFound');
      const view = await as(asha, (s) => getMatter(s, grievance));
      expect(view.stage).toBe('acknowledged');
      expect(view.can.withdraw).toBe(true);
    });
    it('never leaves an open matter with nobody who can read it', async () => {
      const raised = await as(asha, (s) =>
        raiseMatter(s, {
          kind: 'grievance',
          words: 'A grievance only the presiding member can read.',
          respondents: [],
          named: [uid(lead), uid(memberA)],
          aboutManager: false,
        }),
      );
      // The only reader cannot step out by declaring a conflict, through the service or the database.
      expect(
        await code(
          as(chair, (s) =>
            declareConflict(s, { matterId: raised.id, reason: 'I know the person who raised it.' }),
          ),
        ),
      ).toBe('errors.confidential.lastReader');
      expect(
        await refusedByDatabase(
          as(chair, (s) =>
            s.tx
              .insert(caseConflicts)
              .values({ orgId: t.orgId, caseId: raised.id, userId: uid(chair), reason: 'Out.' }),
          ),
        ),
      ).toMatch(/row-level security/i);
      // Nor can they be taken off the committee while it is open.
      expect(
        await code(
          as(admin, (s) =>
            proposeChange(s, {
              committee: 'grievance',
              change: 'remove',
              userId: uid(chair),
              reason: 'Leaving the company.',
            }),
          ),
        ),
      ).toBe('errors.committee.lastReader');
    });
  });

  describe('committee membership', () => {
    it('is changed only by two users, each in their own name, and joins when the change is applied', async () => {
      const [poshCommittee] = await db()
        .select({ id: committees.id })
        .from(committees)
        .where(and(eq(committees.orgId, t.orgId), eq(committees.kind, 'posh')));
      const change =
        (proposedBy: Actor, status: 'pending' | 'approved' = 'pending') =>
        (s: ScopedSession) =>
          s.tx
            .insert(committeeChanges)
            .values({
              orgId: t.orgId,
              committeeId: poshCommittee!.id,
              kind: 'add',
              userId: uid(drifter),
              memberRole: 'member',
              reason: 'Trying the rules.',
              status,
              proposedBy: uid(proposedBy),
              ...(status === 'approved' ? { decidedBy: uid(hr), decidedAt: new Date() } : {}),
            })
            .returning({ id: committeeChanges.id });
      // Proposed already approved, or in someone else's name: refused.
      expect(await refusedByDatabase(as(admin, change(admin, 'approved')))).toMatch(
        /proposed, not decided/i,
      );
      expect(await refusedByDatabase(as(admin, change(hr)))).toMatch(
        /proposed by the user making it/i,
      );
      const [proposed] = await as(admin, change(admin));
      const approve = (named: Actor) => (s: ScopedSession) =>
        s.tx
          .update(committeeChanges)
          .set({ status: 'approved', decidedBy: uid(named), decidedAt: new Date() })
          .where(eq(committeeChanges.id, proposed!.id));
      // Not by the proposer, not by the person added, not in another's name.
      expect(await refusedByDatabase(as(admin, approve(admin)))).toMatch(/second user/i);
      expect(await refusedByDatabase(as(drifter, approve(drifter)))).toMatch(/second user/i);
      expect(await refusedByDatabase(as(hr, approve(admin)))).toMatch(/second user/i);
      await as(hr, approve(hr));
      // Joining is when it is applied: a back-dated row is stamped now, so no older matter opens to the member.
      const started = Date.now() - 1000;
      const [member] = await as(hr, (s) =>
        s.tx
          .insert(committeeMembers)
          .values({
            orgId: t.orgId,
            committeeId: poshCommittee!.id,
            userId: uid(drifter),
            role: 'member',
            changeId: proposed!.id,
            joinedAt: new Date('2001-01-01T00:00:00Z'),
          })
          .returning({ joinedAt: committeeMembers.joinedAt }),
      );
      expect(member!.joinedAt.getTime()).toBeGreaterThan(started);
      expect((await seen(uid(drifter))).cases).toBe(0);
      // A change is used once.
      expect(
        await refusedByDatabase(
          as(hr, (s) =>
            s.tx.insert(committeeMembers).values({
              orgId: t.orgId,
              committeeId: poshCommittee!.id,
              userId: uid(drifter),
              role: 'member',
              changeId: proposed!.id,
            }),
          ),
        ),
      ).toMatch(/committee_members_change_uq|duplicate key|current_uq/i);
    });

    it('cannot be changed by one user alone, nor by an administrator adding themselves', async () => {
      expect(
        await code(
          as(admin, (s) =>
            proposeChange(s, {
              committee: 'posh',
              change: 'add',
              userId: uid(admin),
              reason: 'I would like to sit on it.',
            }),
          ),
        ),
      ).toBe('errors.committee.notYourself');
      // Not even by writing the rows: the database wants a change decided by another user.
      const [poshCommittee] = await db()
        .select({ id: committees.id })
        .from(committees)
        .where(and(eq(committees.orgId, t.orgId), eq(committees.kind, 'posh')));
      const selfApproved = await refusedByDatabase(
        db()
          .insert(committeeChanges)
          .values({
            orgId: t.orgId,
            committeeId: poshCommittee!.id,
            kind: 'add',
            userId: uid(chetan),
            memberRole: 'member',
            reason: 'Self-approved',
            status: 'approved',
            proposedBy: uid(admin),
            decidedBy: uid(admin),
          }),
      );
      expect(selfApproved).toMatch(/proposed, not decided/i);
      const forgedMember = await refusedByDatabase(
        as(admin, (s) =>
          s.tx.insert(committeeMembers).values({
            orgId: t.orgId,
            committeeId: poshCommittee!.id,
            userId: uid(admin),
            role: 'member',
            changeId: '00000000-0000-4000-8000-000000000000',
          }),
        ),
      );
      expect(forgedMember).toMatch(/added by one user and approved by another/i);
    });

    it('needs the external member to hold the committee’s permission and nothing else', async () => {
      expect(
        await code(
          as(admin, (s) =>
            proposeChange(s, {
              committee: 'posh',
              change: 'add',
              userId: uid(chetan),
              memberRole: 'external',
              reason: 'An outside member from the law firm.',
            }),
          ),
        ),
      ).toBe('errors.committee.externalNeedsOwnLogin');
      expect(external.grants.map((g) => g.permission)).toEqual(['confidential.case.read']);
    });
  });

  describe('time limits', () => {
    it('come from the rule pack, and a late stage is shown as late', async () => {
      const limits = await as(chair, (s) => readStageLimits(s, '2026-12-10'));
      expect(limits.posh).toEqual({
        complaintMonths: 3,
        extensionMonths: 3,
        inquiryDays: 90,
        reportDays: 10,
        actionDays: 60,
        appealDays: 90,
      });
      // The company's own version replaces the default from December: the default ends the day before.
      await db().transaction(async (tx) => {
        await tx.execute(sql`set local session_replication_role = replica`);
        await tx
          .update(ruleVersions)
          .set({ effectiveTo: '2026-11-30' })
          .where(
            and(eq(ruleVersions.orgId, t.orgId), eq(ruleVersions.packKey, 'posh_time_limits')),
          );
      });
      // A change made straight in the table is not seen by the cached rule book.
      clearRuleBookCache(t.orgId);
      await withScope(db(), systemActor(t.orgId), (s) =>
        ruleRepository(s).saveVersion({
          ...POSH_DEFAULTS,
          id: 'posh_time_limits:test:2',
          effectiveFrom: '2026-12-01',
          values: { ...POSH_DEFAULTS.values, inquiry_days: { kind: 'count', value: '30' } },
        } as typeof POSH_DEFAULTS),
      );
      expect((await as(chair, (s) => readStageLimits(s, '2026-12-10'))).posh.inquiryDays).toBe(30);
      expect((await as(chair, (s) => readStageLimits(s, '2026-11-01'))).posh.inquiryDays).toBe(90);
    });

    it('shows the committee what is due and what is late, and escalates once to the presiding member', async () => {
      await as(chair, (s) => advanceStage(s, { matterId: posh, to: 'acknowledged' }));
      await as(chair, (s) => advanceStage(s, { matterId: posh, to: 'inquiry' }));
      clock = at('2026-12-20');
      const onTime = await as(chair, (s) => getMatter(s, posh));
      expect(onTime.clock).toMatchObject({
        stage: 'inquiry',
        limitDays: 30,
        dueOn: '2027-01-09',
        late: false,
      });
      clock = at('2027-01-15');
      const late = await as(chair, (s) => getMatter(s, posh));
      expect(late.clock).toMatchObject({ late: true, daysLate: 6 });
      // The complainant sees the stage, not the committee's clock.
      expect((await as(asha, (s) => getMatter(s, posh))).clock).toBeNull();
      const before = (await db().select().from(notifications)).length;
      expect(await escalateLateMatters(db(), t.orgId, { at: clock })).toBe(3); // this one and two grievances
      expect(await escalateLateMatters(db(), t.orgId, { at: clock })).toBe(0);
      expect((await db().select().from(notifications)).length).toBe(before + 3);
    });

    it('never blocks a late complaint: it asks for the reason', async () => {
      clock = at('2026-12-10');
      expect(
        await code(
          as(chetan, (s) =>
            raiseMatter(s, {
              kind: 'posh',
              words: 'This happened a long time ago and I am only now able to say so.',
              incidentOn: '2026-05-01',
              respondents: [],
              named: [],
              aboutManager: false,
            }),
          ),
        ),
      ).toBe('errors.confidential.lateReasonNeeded');
      const raised = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'This happened a long time ago and I am only now able to say so.',
          incidentOn: '2026-05-01',
          lateReason: 'I was afraid of what would follow until I changed teams.',
          respondents: [],
          named: [],
          aboutManager: false,
        }),
      );
      const view = await as(memberB, (s) => getMatter(s, raised.id));
      expect(view.filedLate).toBe(true);
    });

    it('offers conciliation only at the complainant’s request', async () => {
      const raised = await as(chetan, (s) =>
        raiseMatter(s, {
          kind: 'posh',
          words: 'A recent matter that may be settled between us.',
          incidentOn: '2026-12-05',
          respondents: [],
          named: [],
          aboutManager: false,
        }),
      );
      await as(chair, (s) => advanceStage(s, { matterId: raised.id, to: 'acknowledged' }));
      expect(
        await code(as(chair, (s) => advanceStage(s, { matterId: raised.id, to: 'conciliation' }))),
      ).toBe('errors.confidential.conciliationNotRequested');
      await as(chetan, (s) => requestConciliation(s, raised.id));
      await as(chair, (s) => advanceStage(s, { matterId: raised.id, to: 'conciliation' }));
      await as(chair, (s) => advanceStage(s, { matterId: raised.id, to: 'closed' }));
      // One appeal, within the days the pack gives.
      await as(chetan, (s) => fileAppeal(s, { matterId: raised.id, words: 'I wish to appeal.' }));
      expect((await as(chetan, (s) => getMatter(s, raised.id))).stage).toBe('appeal');
      expect(
        await code(as(chetan, (s) => fileAppeal(s, { matterId: raised.id, words: 'Again.' }))),
      ).toBe('errors.confidential.stageNotAllowed');
    });
  });
});
