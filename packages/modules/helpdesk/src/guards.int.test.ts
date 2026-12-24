import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from '@solarhr/db/orm';
import {
  accountGuards,
  committeeMembers,
  committees,
  sessions,
  twoFactors,
  users,
} from '@solarhr/db';
import {
  ACCOUNT_ACTIONS,
  approveRequest,
  isAccountGuarded,
  proposeAccountAction,
  withScope,
  type AccountAction,
  type Actor,
  type ScopedSession,
} from '@solarhr/core';
import { createSeededTestDatabase, databaseTestGate } from '@solarhr/core/testing';
import { listCommittees, proposeChange } from './committee';
import { addLogin, seatMember, seedHelpdeskForTest } from './testing';

/*
 * A person who sits on a committee, the external member too, is a guarded login for as long as they
 * sit: every action that could take over the login (a new number or address, a second factor taken
 * off, sessions ended, the account disabled, a recovery) waits for a second user, and the database
 * refuses the same change made any other way. The guard starts and ends with the membership row.
 */

const gate = await databaseTestGate();

describe.skipIf(!gate.available)('committee members are guarded logins (database)', () => {
  let t: Awaited<ReturnType<typeof createSeededTestDatabase>>;
  let admin: Actor;
  let hr: Actor;
  let director: Actor;
  let chair: Actor;
  let member: Actor;
  let external: Actor;
  let leaver: Actor;
  let outsider: Actor;
  let seq = 0;
  const db = () => t.client.db;
  const as = <R>(actor: Actor, work: (s: ScopedSession) => Promise<R>) =>
    withScope(db(), actor, work);
  const uid = (a: Actor) => a.userId!;
  const guarded = (a: Actor) => isAccountGuarded(db(), t.orgId, uid(a));
  const login = async (a: Actor) =>
    (
      await db()
        .select()
        .from(users)
        .where(eq(users.id, uid(a)))
    )[0]!;
  const addSession = async (a: Actor) => {
    seq += 1;
    await db()
      .insert(sessions)
      .values({
        orgId: t.orgId,
        userId: uid(a),
        token: `guard-test-${uid(a)}-${seq}`,
        expiresAt: new Date(Date.now() + 3_600_000),
      });
  };
  const sessionCount = async (a: Actor) =>
    (
      await db()
        .select()
        .from(sessions)
        .where(eq(sessions.userId, uid(a)))
    ).length;
  const refusal = async (promise: PromiseLike<unknown>): Promise<string> => {
    try {
      await promise;
      return 'NOT REFUSED';
    } catch (error) {
      const e = error as { message: string; cause?: { message?: string } };
      return `${e.message} ${e.cause?.message ?? ''}`;
    }
  };

  beforeAll(async () => {
    t = await createSeededTestDatabase();
    await seedHelpdeskForTest(t);
    admin = await t.actor('admin');
    hr = await t.actor('hradmin');
    director = await t.actor('director');
    chair = await addLogin(t, { name: 'Chair Demo-Guarded', roleKey: 'employee' });
    member = await addLogin(t, { name: 'Member Demo-Guarded', roleKey: 'employee' });
    external = await addLogin(t, { name: 'Outside Demo-Guarded', roleKey: 'external_member' });
    leaver = await addLogin(t, { name: 'Leaver Demo-Guarded', roleKey: 'employee' });
    outsider = await addLogin(t, { name: 'Outsider Demo-Guarded', roleKey: 'employee' });
    const by = { proposedBy: uid(admin), decidedBy: uid(hr) };
    await seatMember(t, { kind: 'posh', userId: uid(chair), role: 'presiding', ...by });
    await seatMember(t, { kind: 'posh', userId: uid(member), role: 'member', ...by });
    await seatMember(t, { kind: 'posh', userId: uid(external), role: 'external', ...by });
    await seatMember(t, { kind: 'posh', userId: uid(leaver), role: 'member', ...by });
    for (const who of [chair, member, external, outsider]) {
      await db()
        .update(users)
        .set({ twoFactorEnabled: true })
        .where(eq(users.id, uid(who)));
      await db()
        .insert(twoFactors)
        .values({ orgId: t.orgId, userId: uid(who), secret: 'test-secret', backupCodes: '[]' });
    }
  }, 300_000);

  afterAll(async () => {
    await t?.drop();
  });

  it('guards every current member, the external member too, and nobody else', async () => {
    expect(await guarded(chair)).toBe(true);
    expect(await guarded(member)).toBe(true);
    expect(await guarded(external)).toBe(true);
    expect(await guarded(leaver)).toBe(true);
    expect(await guarded(outsider)).toBe(false);
    const rows = await db()
      .select({ source: accountGuards.source })
      .from(accountGuards)
      .where(eq(accountGuards.userId, uid(member)));
    expect(rows.map((r) => r.source)).toEqual(['helpdesk.committee']);
  });

  it('no access action takes over a member’s login: each waits for a second user, and nothing changes meanwhile', async () => {
    const values: Partial<Record<AccountAction, string>> = {
      change_phone: '+919000066601',
      change_email: 'taken.over@demo.solarhr.test',
    };
    for (const who of [chair, member, external]) {
      for (const action of ACCOUNT_ACTIONS) {
        await addSession(who);
        const before = await login(who);
        const sessionsBefore = await sessionCount(who);
        const proposal = await as(admin, (s) =>
          proposeAccountAction(s, {
            userId: uid(who),
            action,
            value: values[action] ?? null,
          }).catch(
            // An action that does not apply to this login (it is not disabled, say) is refused in
            // words, before anything is proposed: also no way in.
            (error: { code?: string }) => error,
          ),
        );
        if ('code' in proposal) {
          expect(proposal.code, action).toMatch(/^errors\.access\./);
        } else {
          expect(proposal.status, `${action} on ${before.name}`).toBe('pending');
        }
        const after = await login(who);
        expect(
          [after.email, after.phoneNumber, after.status, after.twoFactorEnabled],
          action,
        ).toEqual([before.email, before.phoneNumber, before.status, before.twoFactorEnabled]);
        expect(await sessionCount(who), action).toBe(sessionsBefore);
        // The proposer is never the second user.
        if (!('code' in proposal) && proposal.approvalRequestId) {
          await expect(
            as(admin, (s) => approveRequest(s, proposal.approvalRequestId!)),
          ).rejects.toMatchObject({ code: 'errors.approvals.makerChecker' });
        }
      }
    }
  });

  it('the database refuses the same changes made by application code, whoever the administrator is', async () => {
    for (const who of [chair, external]) {
      for (const change of [
        sql`update users set phone_number = '+919000066699' where id = ${uid(who)}`,
        sql`update users set email = 'x.taken@demo.solarhr.test' where id = ${uid(who)}`,
        sql`update users set status = 'disabled' where id = ${uid(who)}`,
        sql`update users set two_factor_enabled = false where id = ${uid(who)}`,
      ]) {
        expect(await refusal(as(admin, (s) => s.tx.execute(change)))).toMatch(/second user/);
        expect(await refusal(as(hr, (s) => s.tx.execute(change)))).toMatch(/second user/);
      }
    }
    // Nor can application code lift the guard: it cannot write the table at all.
    expect(
      await refusal(
        as(admin, (s) =>
          s.tx.execute(sql`delete from account_guards where user_id = ${uid(chair)}`),
        ),
      ),
    ).toMatch(/permission denied/i);
    expect(await guarded(chair)).toBe(true);
  });

  it('a second user can still approve an action on a member, and then it applies', async () => {
    const proposal = await as(admin, (s) =>
      proposeAccountAction(s, { userId: uid(leaver), action: 'end_sessions' }),
    );
    expect(proposal.status).toBe('pending');
    await addSession(leaver);
    await as(director, (s) => approveRequest(s, proposal.approvalRequestId!));
    expect(await sessionCount(leaver)).toBe(0);
  });

  it('ends with the membership: a member who leaves is unguarded again, one who sits on two committees stays guarded for the other', async () => {
    // The leaver also joins the grievance committee: two guards, one per committee.
    await seatMember(t, {
      kind: 'grievance',
      userId: uid(leaver),
      role: 'member',
      proposedBy: uid(admin),
      decidedBy: uid(hr),
    });
    const guards = async () =>
      (
        await db()
          .select()
          .from(accountGuards)
          .where(eq(accountGuards.userId, uid(leaver)))
      ).length;
    expect(await guards()).toBe(2);

    // Removed from the Internal Committee the way a real change is: proposed, then approved by another.
    const proposed = await as(admin, (s) =>
      proposeChange(s, {
        committee: 'posh',
        change: 'remove',
        userId: uid(leaver),
        reason: 'Moving to another site for good.',
      }),
    );
    const request = await db().execute<{ id: string }>(
      sql`select id from approval_requests where entity_id = ${proposed}`,
    );
    await as(hr, (s) => approveRequest(s, request.rows[0]!.id));
    expect(await guards()).toBe(1);
    expect(await guarded(leaver)).toBe(true);
    const roster = await as(director, (s) => listCommittees(s));
    expect(roster.find((c) => c.kind === 'posh')!.members.map((m) => m.userId)).not.toContain(
      uid(leaver),
    );

    // Off the grievance committee too (the membership row ends): no guard is left.
    const [grievance] = await db()
      .select({ id: committees.id })
      .from(committees)
      .where(and(eq(committees.orgId, t.orgId), eq(committees.kind, 'grievance')));
    const removal = await as(admin, (s) =>
      proposeChange(s, {
        committee: 'grievance',
        change: 'remove',
        userId: uid(leaver),
        reason: 'Leaving the committee as well.',
      }),
    );
    const second = await db().execute<{ id: string }>(
      sql`select id from approval_requests where entity_id = ${removal}`,
    );
    await as(hr, (s) => approveRequest(s, second.rows[0]!.id));
    const [row] = await db()
      .select({ leftAt: committeeMembers.leftAt })
      .from(committeeMembers)
      .where(
        and(
          eq(committeeMembers.committeeId, grievance!.id),
          eq(committeeMembers.userId, uid(leaver)),
        ),
      );
    expect(row?.leftAt).not.toBeNull();
    expect(await guards()).toBe(0);
    expect(await guarded(leaver)).toBe(false);

    // And an action on them applies at once again, as for any ordinary login.
    const result = await as(admin, (s) =>
      proposeAccountAction(s, { userId: uid(leaver), action: 'end_sessions' }),
    );
    expect(result.status).toBe('applied');
  });
});
