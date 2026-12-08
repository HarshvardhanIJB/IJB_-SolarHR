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
import { getFieldCipher, notify, ScopedSession, systemActor, withScope } from '@solarhr/core';
import { orgToday, usersGranted } from './context';
import { assetEvents } from './notify';
import { assetsPermissions as p } from './permissions';
import { policyBook, reminderDays } from './policy';

/*
 * Warranty and replacement reminders. Idempotent: the reminder row is the claim, so a re-run or a
 * second worker sends nothing twice. The claim and the message stand or fall together, so a send
 * that fails is tried again on the next run. Lead times, and how long after a replacement was due
 * reminding stops, come from the asset policy.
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
        let days: ReturnType<typeof reminderDays>;
        try {
          days = reminderDays(await policyBook(s), today);
        } catch {
          return;
        }
        /** Claims the reminder and sends it in one savepoint; false when there was nothing to do. */
        const deliver = async (
          kind: 'warranty' | 'replacement',
          refId: string,
          dueOn: string,
          messages: {
            to: readonly (string | null)[];
            vars: Record<string, string>;
            path: string;
          }[],
        ): Promise<boolean> => {
          try {
            return await s.tx.transaction(async (inner) => {
              const claimed = await inner
                .insert(assetReminders)
                .values({ orgId: org.id, kind, refId, dueOn })
                .onConflictDoNothing()
                .returning({ id: assetReminders.id });
              if (claimed.length === 0) return false;
              const session = new ScopedSession(inner, s.actor, getFieldCipher());
              const event = assetEvents[kind];
              for (const message of messages) {
                const recipients = [...new Set(message.to.filter((id): id is string => !!id))];
                if (recipients.length > 0)
                  await notify(session, {
                    event,
                    recipients,
                    vars: message.vars,
                    link: { path: message.path },
                  });
              }
              return true;
            });
          } catch (error) {
            result.errors += 1;
            console.warn(`[assets] reminder not sent: ${(error as Error).name}`);
            return false;
          }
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
          const sent = await deliver('warranty', asset.id, end, [
            {
              to: staff,
              vars: { itemName: `${asset.name} (${asset.tag})`, dueDate: day(end) },
              path: `/staff/assets/${asset.id}`,
            },
          ]);
          if (sent) result.warranty += 1;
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
          if (on < addDays(today, -days.stopAfter)) continue;
          const vars = { itemName: row.typeName, personName: row.personName, dueDate: day(on) };
          const sent = await deliver('replacement', row.holding.id, on, [
            { to: staff, vars, path: '/staff/assets/handovers' },
            { to: [row.userId], vars, path: '/staff/me/assets' },
          ]);
          if (sent) result.replacement += 1;
        }
      });
    } catch (error) {
      result.errors += 1;
      console.warn(`[assets] reminders failed: ${(error as Error).name}`);
    }
  }
  return result;
}
