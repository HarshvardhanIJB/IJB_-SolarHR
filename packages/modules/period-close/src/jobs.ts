import { eq } from '@solarhr/db/orm';
import { orgs, periodCloseReminders, periodCloseSettings, type Database } from '@solarhr/db';
import { notify, systemActor, withScope } from '@solarhr/core';
import { AUDIT } from './constants';
import { today as orgDate } from './context';
import { periodCloseEvents } from './events';
import { materialisePeriods, toCycle } from './periods';
import { loadPeriodState, type PeriodState } from './state';
import { addDays, diffDays } from './pure';

/*
 * The reminder job. As the cut-off nears, a manager who has not confirmed their team gets a
 * reminder at each interval the settings name (days before the cut-off, 0 = the day itself). One row
 * per period, manager and interval makes a second run add nothing; a run that comes late sends one
 * reminder for the most urgent interval it missed. Managers waiting on the level below are not
 * reminded yet: the line shows who holds them up. Reminders stop once the period is further past its
 * cut-off than the largest interval was before it.
 */

export interface ReminderResult {
  orgs: number;
  reminded: number;
  errors: number;
}

/** The intervals due for a period `daysToCutOff` days from its cut-off (all intervals at or past that distance). */
export function dueIntervals(reminderDays: readonly number[], daysToCutOff: number): number[] {
  return [...new Set(reminderDays)].filter((d) => daysToCutOff <= d).sort((a, b) => b - a);
}

async function remindOrg(db: Database, orgId: string, now: Date): Promise<number> {
  let reminded = 0;
  await withScope(db, systemActor(orgId), async (t) => {
    const today = await orgDate(t, now);
    const settings = await t.tx
      .select()
      .from(periodCloseSettings)
      .where(eq(periodCloseSettings.orgId, orgId));
    // A fixed order: periods are created (and locked) entity by entity.
    const entities = [...new Set(settings.map((x) => x.legalEntityId))].sort();
    for (const legalEntityId of entities) {
      const cycle = settings.filter((x) => x.legalEntityId === legalEntityId);
      const periods = await materialisePeriods(t, {
        legalEntityId,
        from: addDays(today, -75),
        to: today,
      });
      for (const period of periods) {
        if (period.status === 'closed' || today <= period.toDate) continue;
        const inForce = cycle.find((c) => c.id === period.settingsId) ?? cycle[cycle.length - 1]!;
        const daysToCutOff = diffDays(today, period.cutOffDate);
        const intervals = toCycle(inForce).reminderDays;
        // Reminders run from the first interval until as long after the cut-off as that interval was
        // before it; a period overdue for longer is left to the line view (nobody is nagged for ever).
        if (intervals.length === 0 || daysToCutOff < -Math.max(...intervals)) continue;
        const due = dueIntervals(intervals, daysToCutOff);
        if (due.length === 0) continue;
        const state: PeriodState = await loadPeriodState(t, period, now);
        for (const group of state.line.groups) {
          const progress = state.progress.get(group.key)!;
          if (group.key === 'hr' || !group.managerPersonId) continue;
          if (progress.total === 0 || progress.state === 'confirmed') continue;
          if (progress.blockedBy.length > 0) continue;
          const userId = state.userIds.get(group.managerPersonId) ?? null;
          if (!userId) continue;
          let fresh = false;
          for (const offsetDays of due) {
            const inserted = await t.tx
              .insert(periodCloseReminders)
              .values({
                orgId,
                periodId: period.id,
                groupKey: group.key,
                offsetDays,
                recipientUserId: userId,
                sentAt: now,
              })
              .onConflictDoNothing()
              .returning({ id: periodCloseReminders.id });
            if (inserted[0]) fresh = true;
          }
          if (!fresh) continue;
          await notify(t, {
            event: periodCloseEvents.reminder,
            recipients: [userId],
            vars: {
              periodLabel: `${period.fromDate} to ${period.toDate}`,
              dueDate: period.cutOffDate,
              people: progress.unconfirmed + progress.stale,
            },
            link: { path: '/staff/attendance/verification' },
          });
          await t.audit({
            action: 'period_close.reminder.sent',
            entityType: AUDIT.reminder,
            entityId: period.id,
            metadata: { groupKey: group.key, daysToCutOff },
          });
          reminded += 1;
        }
      }
    }
  });
  return reminded;
}

/** Sends the reminders due now, one organisation at a time. Reports counts, never names. */
export async function runReminderJob(
  db: Database,
  options: { now: Date },
): Promise<ReminderResult> {
  const result: ReminderResult = { orgs: 0, reminded: 0, errors: 0 };
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    result.orgs += 1;
    try {
      result.reminded += await remindOrg(db, org.id, options.now);
    } catch {
      result.errors += 1;
    }
  }
  return result;
}
