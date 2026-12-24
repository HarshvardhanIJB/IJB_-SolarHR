import { and, desc, eq, sql } from '@solarhr/db/orm';
import { approvalRequests, expenseDimensions, locations, people } from '@solarhr/db';
import { approveRequest, withScope, type Actor, type ScopedSession } from '@solarhr/core';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedExpenses } from '@solarhr/module-expenses/seed';
import { proposeFloat, receiveCash } from './floats';
import { registerPettyCashModule } from './register';
import { seedPettyCash } from './seed';

/** Adds expense categories (which petty cash uses) and petty cash's reference data. */
export async function seedPettyCashForTest(
  t: Pick<SeededTestDatabase, 'client' | 'orgId'>,
): Promise<void> {
  await seedExpenses(t.client.db, t.orgId);
  await seedPettyCash(t.client.db, t.orgId);
}

/** The person record behind a seeded login. */
export async function personOf(t: SeededTestDatabase, userKey: string): Promise<string> {
  const [row] = await t.client.db
    .select({ id: people.id })
    .from(people)
    .where(and(eq(people.orgId, t.orgId), eq(people.userId, t.userId(userKey))));
  return row!.id;
}

/** One invented expense category code. */
export async function someCategory(t: SeededTestDatabase): Promise<string> {
  const [row] = await t.client.db
    .select({ code: expenseDimensions.code })
    .from(expenseDimensions)
    .where(and(eq(expenseDimensions.orgId, t.orgId), eq(expenseDimensions.kind, 'category')))
    .orderBy(expenseDimensions.sortOrder)
    .limit(1);
  return row!.code;
}

/** The latest approval request of a record. */
export async function latestRequest(t: SeededTestDatabase, entityType: string, entityId: string) {
  const [row] = await t.client.db
    .select()
    .from(approvalRequests)
    .where(
      and(eq(approvalRequests.entityType, entityType), eq(approvalRequests.entityId, entityId)),
    )
    .orderBy(desc(approvalRequests.createdAt))
    .limit(1);
  return row!;
}

export async function approveAs(
  t: SeededTestDatabase,
  actor: Actor,
  entityType: string,
  entityId: string,
) {
  const request = await latestRequest(t, entityType, entityId);
  return withScope(t.client.db, actor, (s) => approveRequest(s, request.id, { comment: null }));
}

/** A float of the Pune entity, approved and with its opening cash received. */
export async function openActiveFloat(
  t: SeededTestDatabase,
  input: {
    accounts: Actor;
    director: Actor;
    custodian: Actor;
    custodianPersonId: string;
    code: string;
    limitPaise: bigint;
    openingPaise: bigint;
  },
): Promise<{ floatId: string; changeId: string }> {
  registerPettyCashModule();
  const [location] = await t.client.db
    .select({ id: locations.id })
    .from(locations)
    .where(and(eq(locations.orgId, t.orgId), eq(locations.legalEntityId, t.id('entity:DHE'))))
    .limit(1);
  const made = await withScope(t.client.db, input.accounts, (s) =>
    proposeFloat(s, {
      code: input.code,
      name: `${input.code} site office`,
      legalEntityId: t.id('entity:DHE'),
      locationId: location!.id,
      custodianPersonId: input.custodianPersonId,
      limitPaise: input.limitPaise,
      openingPaise: input.openingPaise,
    }),
  );
  await approveAs(t, input.director, 'pettycash.float_change', made.changeId);
  await withScope(t.client.db, input.custodian, (s) => receiveCash(s, made.changeId));
  return made;
}

/**
 * Two transactions that meet: `first` does its work and is held open; `second` starts and must wait
 * for that very transaction (at the statement `waitingAt` names), and only then is `first` let go.
 */
export async function overlap<A, B>(
  t: SeededTestDatabase,
  first: { actor: Actor; work: (s: ScopedSession) => Promise<A> },
  second: () => Promise<B>,
  waitingAt: 'petty_cash_floats' | 'pg_advisory_xact_lock' = 'petty_cash_floats',
): Promise<[PromiseSettledResult<A>, PromiseSettledResult<B>]> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let working!: (pid: number) => void;
  const started = new Promise<number>((resolve) => (working = resolve));
  const slow = withScope(t.client.db, first.actor, async (s) => {
    const result = await first.work(s);
    const backend = await s.tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
    working(backend.rows[0]!.pid);
    await held;
    return result;
  });
  // A first transaction that fails never reaches `working`: its failure ends the wait.
  const pid = await Promise.race([started, slow.then(() => started)]);
  const fast = second();
  const settledFast = Promise.allSettled([fast]);
  try {
    for (let tries = 0; ; tries += 1) {
      const blocked = await t.client.db.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity
             where ${pid} = any(pg_blocking_pids(pid)) and query ilike ${`%${waitingAt}%`}`,
      );
      if (blocked.rows[0]!.n > 0) break;
      if (tries > 200) throw new Error(`the second transaction never waited at ${waitingAt}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  } finally {
    release();
  }
  const [a] = await Promise.allSettled([slow]);
  const [b] = await settledFast;
  return [a!, b!];
}
