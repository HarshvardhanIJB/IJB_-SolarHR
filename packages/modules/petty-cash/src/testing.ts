import { and, eq } from '@solarhr/db/orm';
import { expenseDimensions, people } from '@solarhr/db';
import type { SeededTestDatabase } from '@solarhr/core/testing';
import { seedExpenses } from '@solarhr/module-expenses/seed';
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
