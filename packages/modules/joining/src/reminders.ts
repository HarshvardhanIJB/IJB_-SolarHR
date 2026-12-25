import { and, asc, eq, inArray, ne } from '@solarhr/db/orm';
import {
  joiningAcknowledgements,
  joiningPolicies,
  joiningReminders,
  joiningTasks,
  joinings,
  orgs,
  probationPeriods,
  probationReviews,
  employmentDetails,
  type Database,
} from '@solarhr/db';
import { getFieldCipher, ScopedSession, systemActor, withScope } from '@solarhr/core';
import { usersWithPermission } from '@solarhr/module-recruitment';
import { orgToday, usersWithRole } from './context';
import { reminderLead } from './logic';
import { managerForSeat, personNames, personUserId, seatOfPerson } from './lookup';
import { joiningEvents, notifyQuietly, STAFF_LINKS } from './notify';
import { joiningPermissions as p } from './permissions';
import { loadSettings } from './settings';

const sub = (s: ScopedSession, inner: ScopedSession['tx']) =>
  new ScopedSession(inner, s.actor, getFieldCipher());

export interface ReminderResult {
  tasks: number;
  policies: number;
  probations: number;
  errors: number;
}

/** Claims one reminder: true when this run is the first to send it (the unique row is the claim). */
async function claim(
  s: ScopedSession,
  kind: 'task' | 'acknowledgement' | 'probation',
  subjectId: string,
  leadDays: number,
): Promise<boolean> {
  const rows = await s.tx
    .insert(joiningReminders)
    .values({ orgId: s.actor.orgId, subjectKind: kind, subjectId, leadDays })
    .onConflictDoNothing()
    .returning({ id: joiningReminders.id });
  return rows.length > 0;
}

/**
 * Reminds owners of tasks, joiners of policies and managers of probations. The lead times are
 * settings; the tightest lead already reached is sent once per task, policy or probation, so
 * running it twice, or late, sends nothing twice. The date is the organisation's own.
 */
export async function runJoiningReminders(
  db: Database,
  options: { now?: Date } = {},
): Promise<ReminderResult> {
  const now = options.now ?? new Date();
  const result: ReminderResult = { tasks: 0, policies: 0, probations: 0, errors: 0 };
  for (const { id: orgId } of await db.select({ id: orgs.id }).from(orgs)) {
    let settings;
    try {
      settings = await loadSettings(db, orgId);
    } catch {
      continue; // joining is not set up in this organisation
    }
    const today = await orgToday(db, orgId, now);
    await withScope(db, systemActor(orgId), async (s) => {
      // Tasks of people who have not joined or have just joined and whose due date is near.
      const open = await s.tx
        .select({ task: joiningTasks, joining: joinings })
        .from(joiningTasks)
        .innerJoin(joinings, eq(joinings.id, joiningTasks.joiningId))
        .where(
          and(
            eq(joiningTasks.orgId, orgId),
            eq(joiningTasks.status, 'open'),
            ne(joinings.status, 'did_not_join'),
          ),
        );
      const hr = (await usersWithPermission(s.tx, orgId, p['joining.record.manage'], today)).map(
        (u) => u.id,
      );
      for (const { task, joining } of open) {
        if (task.ownerKind === 'joiner') continue;
        const lead = reminderLead(task.dueDate, today, settings.taskReminderDays);
        if (lead === null) continue;
        try {
          await s.tx.transaction(async (inner) => {
            const t = sub(s, inner);
            if (!(await claim(t, 'task', task.id, lead))) return;
            const owners = task.assigneeUserId
              ? [task.assigneeUserId]
              : task.ownerKind === 'role' && task.ownerRoleKey
                ? await usersWithRole(inner, orgId, task.ownerRoleKey, today)
                : hr;
            await notifyQuietly(
              t,
              joiningEvents.taskReminder,
              owners,
              {
                taskTitle: task.title,
                joinerName: (joining.facts as { candidateName?: string }).candidateName ?? '',
                dueDate: task.dueDate,
              },
              STAFF_LINKS.myTasks,
            );
            result.tasks += 1;
          });
        } catch {
          result.errors += 1;
        }
      }
      // Policies still unsigned near their due date go to the person who has to sign.
      const acks = await s.tx
        .select({ ack: joiningAcknowledgements, policy: joiningPolicies })
        .from(joiningAcknowledgements)
        .innerJoin(joiningPolicies, eq(joiningPolicies.id, joiningAcknowledgements.policyId))
        .where(
          and(
            eq(joiningAcknowledgements.orgId, orgId),
            ne(joiningAcknowledgements.status, 'signed'),
          ),
        );
      for (const { ack, policy } of acks) {
        if (!ack.dueDate) continue;
        const lead = reminderLead(ack.dueDate, today, settings.policyReminderDays);
        if (lead === null) continue;
        try {
          await s.tx.transaction(async (inner) => {
            const t = sub(s, inner);
            const [joining] = ack.joiningId
              ? await inner.select().from(joinings).where(eq(joinings.id, ack.joiningId))
              : [];
            // Not claimed either, so an undone mark is reminded again.
            if (joining?.status === 'did_not_join') return;
            if (!(await claim(t, 'acknowledgement', ack.id, lead))) return;
            const userId =
              joining?.candidateUserId && joining.status === 'preparing'
                ? joining.candidateUserId
                : await personUserId(inner, orgId, ack.personId);
            await notifyQuietly(
              t,
              joiningEvents.policyReminder,
              [userId],
              { policyTitle: policy.title, dueDate: ack.dueDate! },
              joining?.status === 'preparing'
                ? STAFF_LINKS.candidateWelcome
                : joining
                  ? STAFF_LINKS.welcome
                  : STAFF_LINKS.policies,
            );
            result.policies += 1;
          });
        } catch {
          result.errors += 1;
        }
      }
      // Probations: the manager is reminded ahead of the end until there is a review or a confirmation.
      const periods = await s.tx
        .select()
        .from(probationPeriods)
        .where(eq(probationPeriods.orgId, orgId))
        .orderBy(asc(probationPeriods.createdAt));
      const latest = new Map<string, (typeof periods)[number]>();
      for (const period of periods) latest.set(period.employmentId, period);
      const ids = [...latest.keys()];
      if (ids.length === 0) return;
      const confirmed = new Set(
        (
          await s.tx
            .select({
              id: employmentDetails.employmentId,
              date: employmentDetails.confirmationDate,
            })
            .from(employmentDetails)
            .where(inArray(employmentDetails.employmentId, ids))
        )
          .filter((r) => r.date !== null)
          .map((r) => r.id),
      );
      const reviewed = new Set(
        (
          await s.tx
            .select({ id: probationReviews.employmentId, periodId: probationReviews.periodId })
            .from(probationReviews)
            .where(
              and(
                inArray(probationReviews.employmentId, ids),
                ne(probationReviews.status, 'withdrawn'),
              ),
            )
        ).map((r) => r.periodId),
      );
      for (const [employmentId, period] of latest) {
        if (confirmed.has(employmentId) || reviewed.has(period.id)) continue;
        const lead = reminderLead(period.endDate, today, settings.probationReminderDays);
        if (lead === null) continue;
        try {
          await s.tx.transaction(async (inner) => {
            const t = sub(s, inner);
            if (!(await claim(t, 'probation', period.id, lead))) return;
            const positionId = await seatOfPerson(inner, orgId, period.personId, today);
            const manager = positionId
              ? await managerForSeat(t, positionId, today).catch(() => null)
              : null;
            const name =
              (await personNames(inner, orgId, [period.personId])).get(period.personId)?.name ?? '';
            await notifyQuietly(
              t,
              joiningEvents.probationReminder,
              [manager?.userId],
              { employeeName: name, endDate: period.endDate },
              STAFF_LINKS.probation,
            );
            result.probations += 1;
          });
        } catch {
          result.errors += 1;
        }
      }
    });
  }
  return result;
}
