import { and, eq, ne } from '@solarhr/db/orm';
import {
  onboardingCases,
  onboardingItems,
  onboardingReminders,
  orgs,
  type Database,
} from '@solarhr/db';
import { systemActor, withScope } from '@solarhr/core';
import { orgToday } from './context';
import { loadSettings } from './settings';
import { remindersDue } from './state';
import {
  notifyQuietly,
  onboardingEvents as events,
  caseLinkForCandidate,
  caseLinkForStaff,
} from './notify';
import { orgsName, staffWithPermission } from './people-lookup';
import { onboardingPermissions as p } from './permissions';

export interface FollowSweepResult {
  reminded: number;
  errors: number;
}

/**
 * Reminds the candidate and HR before a promised ("to follow") document is due. The lead times are a
 * setting; the tightest lead already reached is sent once per item, lead and audience (the unique
 * row is the claim), so running it twice, or late, sends nothing twice. The date is the organisation's.
 */
export async function runFollowSweep(
  db: Database,
  options: { now?: Date } = {},
): Promise<FollowSweepResult> {
  const now = options.now ?? new Date();
  const result: FollowSweepResult = { reminded: 0, errors: 0 };
  for (const { id: orgId } of await db.select({ id: orgs.id }).from(orgs)) {
    const today = await orgToday(db, orgId, now);
    let leads: number[];
    try {
      leads = (await loadSettings(db, orgId)).reminderDays;
    } catch {
      continue; // onboarding is not set up in this organisation
    }
    const open = await db
      .select({
        item: onboardingItems,
        candidateUserId: onboardingCases.candidateUserId,
        facts: onboardingCases.facts,
        caseId: onboardingCases.id,
      })
      .from(onboardingItems)
      .innerJoin(onboardingCases, eq(onboardingCases.id, onboardingItems.caseId))
      .where(
        and(
          eq(onboardingItems.orgId, orgId),
          eq(onboardingItems.status, 'to_follow'),
          ne(onboardingCases.status, 'cancelled'),
        ),
      );
    const due = remindersDue(
      open.map((o) => ({
        itemId: o.item.id,
        status: 'to_follow' as const,
        toFollowDue: o.item.toFollowDue,
      })),
      today,
      leads,
    );
    for (const reminder of due) {
      const row = open.find((o) => o.item.id === reminder.itemId)!;
      try {
        await withScope(db, systemActor(orgId), async (s) => {
          for (const audience of ['candidate', 'hr'] as const) {
            const claimed = await s.tx
              .insert(onboardingReminders)
              .values({ orgId, itemId: reminder.itemId, leadDays: reminder.leadDays, audience })
              .onConflictDoNothing()
              .returning({ id: onboardingReminders.id });
            if (claimed.length === 0) continue;
            const candidateName = String(
              (row.facts as { candidateName?: string }).candidateName ?? '',
            );
            if (audience === 'candidate') {
              await notifyQuietly(
                s,
                events.followCandidate,
                [row.candidateUserId],
                {
                  documentName: row.item.label,
                  dueDate: reminder.dueDate,
                  companyName: await orgsName(s.tx, orgId),
                },
                caseLinkForCandidate(),
              );
            } else {
              await notifyQuietly(
                s,
                events.followHr,
                await staffWithPermission(s, p['onboarding.case.manage']),
                { candidateName, documentName: row.item.label, dueDate: reminder.dueDate },
                caseLinkForStaff(row.caseId),
              );
            }
            result.reminded += 1;
          }
        });
      } catch {
        result.errors += 1;
      }
    }
  }
  return result;
}
