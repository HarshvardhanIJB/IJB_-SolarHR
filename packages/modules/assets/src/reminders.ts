import { and, eq, isNotNull, notInArray } from '@solarhr/db/orm';
import {
  assetHoldings,
  assetReminders,
  assets,
  assetTypes,
  orgs,
  people,
  type Database,
} from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { orgToday, usersGranted } from './context';
import { assetEvents, notifyQuietly } from './notify';
import { assetsPermissions as p } from './permissions';
import { policyBook, reminderDays } from './policy';

/*
 * Warranty and replacement reminders. Idempotent: the reminder row is the claim, so a re-run or a
 * second worker sends nothing twice. Lead times come from the asset policy.
 */

const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const day = (iso: string) => iso.split('-').reverse().join('-');

export async function runAssetReminders(
  db: Database,
  options: { now?: Date } = {},
): Promise<{ warranty: number; replacement: number; errors: number }> {
  const result = { warranty: 0, replacement: 0, errors: 0 };
  const organisations = await db.select({ id: orgs.id }).from(orgs);
  for (const org of organisations) {
    try {
      await withScope(db, systemActor(org.id), async (s) => {
        const today = await orgToday(s.tx, org.id, options.now);
        let days: { warranty: number; replacement: number };
        try {
          days = reminderDays(await policyBook(s), today);
        } catch {
          return;
        }
        const claim = async (kind: 'warranty' | 'replacement', refId: string, dueOn: string) => {
          const claimed = await s.tx
            .insert(assetReminders)
            .values({ orgId: org.id, kind, refId, dueOn })
            .onConflictDoNothing()
            .returning({ id: assetReminders.id });
          return claimed.length > 0;
        };
        const staff = await usersGranted(s, p['assets.register.manage'], today);

        const equipment = await s.tx
          .select()
          .from(assets)
          .where(
            and(
              eq(assets.orgId, org.id),
              isNotNull(assets.warrantyEnd),
              notInArray(assets.status, ['lost', 'retired']),
            ),
          );
        for (const asset of equipment) {
          const end = asset.warrantyEnd!;
          if (end < today || end > addDays(today, days.warranty)) continue;
          if (!(await claim('warranty', asset.id, end))) continue;
          await notifyQuietly(
            s,
            assetEvents.warranty,
            staff,
            { itemName: `${asset.name} (${asset.tag})`, dueDate: day(end) },
            `/staff/assets/${asset.id}`,
          );
          result.warranty += 1;
        }

        const due = await s.tx
          .select({
            holding: assetHoldings,
            typeName: assetTypes.name,
            personName: people.fullName,
            userId: people.userId,
          })
          .from(assetHoldings)
          .innerJoin(assetTypes, eq(assetTypes.id, assetHoldings.typeId))
          .innerJoin(people, eq(people.id, assetHoldings.personId))
          .where(
            and(
              eq(assetHoldings.orgId, org.id),
              eq(assetHoldings.outcome, 'held'),
              isNotNull(assetHoldings.replacementDueOn),
            ),
          );
        for (const row of due) {
          const on = row.holding.replacementDueOn!;
          if (on > addDays(today, days.replacement)) continue;
          if (!(await claim('replacement', row.holding.id, on))) continue;
          const vars = { itemName: row.typeName, personName: row.personName, dueDate: day(on) };
          await notifyQuietly(s, assetEvents.replacement, staff, vars, '/staff/assets/handovers');
          await notifyQuietly(
            s,
            assetEvents.replacement,
            [row.userId],
            vars,
            '/staff/me/assets',
          );
          result.replacement += 1;
        }
      });
    } catch (error) {
      result.errors += 1;
      console.warn(`[assets] reminders failed: ${(error as Error).name}`);
    }
  }
  return result;
}
