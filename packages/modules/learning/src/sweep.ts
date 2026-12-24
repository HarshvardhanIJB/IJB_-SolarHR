import { and, eq, isNotNull, isNull } from '@solarhr/db/orm';
import {
  learningAssignments,
  learningCertificationTypes,
  learningPersonCertifications,
  learningReminders,
  learningTrainings,
  orgs,
  type Database,
} from '@solarhr/db';
import { ScopedSession, getFieldCipher, systemActor, withScope } from '@solarhr/core';
import { PATHS } from './constants';
import { orgToday, seatedPeople, send, type SeatedPerson } from './context';
import { readSettings } from './catalogue';
import { learningEvents } from './events';
import { now as clockNow } from './clock';
import { assignmentReminder, certificateReminder, type Reminder } from './pure';

export interface ReminderResult {
  certificates: number;
  assignments: number;
}

/**
 * One record's claim and messages in a savepoint of their own: a failure undoes only that record,
 * so it is tried again on the next run and the others go out. Logs the record, never a name.
 */
async function each(
  s: ScopedSession,
  what: string,
  work: (inner: ScopedSession) => Promise<boolean>,
): Promise<boolean> {
  try {
    return await s.tx.transaction((tx) => work(new ScopedSession(tx, s.actor, getFieldCipher())));
  } catch (error) {
    console.warn(`[learning] reminder failed for ${what}: ${(error as Error).name}`);
    return false;
  }
}

/**
 * Claims the reached thresholds of one record. True when the one to send had not been claimed
 * before: the unique key makes a second run, or a second worker, send nothing.
 */
async function claim(
  s: ScopedSession,
  subjectType: 'certification' | 'assignment',
  subjectId: string,
  reminder: Reminder,
  today: string,
  forDate: string,
): Promise<boolean> {
  const made = await s.tx
    .insert(learningReminders)
    .values(
      reminder.claim.map((threshold) => ({
        orgId: s.actor.orgId,
        subjectType,
        subjectId,
        threshold,
        forDate,
        sentOn: today,
      })),
    )
    .onConflictDoNothing()
    .returning({ threshold: learningReminders.threshold });
  return made.some((row) => row.threshold === reminder.send);
}

async function certificateReminders(
  s: ScopedSession,
  today: string,
  days: readonly number[],
  seats: Map<string, SeatedPerson>,
): Promise<number> {
  const rows = await s.tx
    .select({
      id: learningPersonCertifications.id,
      personId: learningPersonCertifications.personId,
      expiresOn: learningPersonCertifications.expiresOn,
      name: learningCertificationTypes.name,
    })
    .from(learningPersonCertifications)
    .innerJoin(
      learningCertificationTypes,
      eq(learningCertificationTypes.id, learningPersonCertifications.certificationTypeId),
    )
    .where(
      and(
        eq(learningPersonCertifications.orgId, s.actor.orgId),
        eq(learningPersonCertifications.status, 'confirmed'),
        isNotNull(learningPersonCertifications.expiresOn),
      ),
    );
  let sent = 0;
  for (const row of rows) {
    // Somebody who has left holds no seat: nothing is sent about them.
    const person = seats.get(row.personId);
    if (!person) continue;
    const reminder = certificateReminder(row.expiresOn!, today, days);
    if (!reminder) continue;
    const told = await each(s, `certification ${row.id}`, async (s) => {
      if (!(await claim(s, 'certification', row.id, reminder, today, row.expiresOn!))) return false;
      const expired = row.expiresOn! < today;
      const vars = { certificate: row.name, date: row.expiresOn! };
      if (person.userId) {
        await send(s, {
          event: expired ? learningEvents.certificateExpired : learningEvents.certificateExpiring,
          recipients: [person.userId],
          vars,
          link: { path: PATHS.mine },
        });
      }
      if (person.managerUserId) {
        await send(s, {
          event: expired
            ? learningEvents.teamCertificateExpired
            : learningEvents.teamCertificateExpiring,
          recipients: [person.managerUserId],
          vars: { person: person.name, ...vars },
          link: { path: PATHS.certifications },
        });
      }
      return true;
    });
    if (told) sent += 1;
  }
  return sent;
}

async function assignmentReminders(
  s: ScopedSession,
  today: string,
  dueSoonDays: number,
  repeatDays: number,
  seats: Map<string, SeatedPerson>,
): Promise<number> {
  const rows = await s.tx
    .select({
      id: learningAssignments.id,
      personId: learningAssignments.personId,
      dueOn: learningAssignments.dueOn,
      name: learningTrainings.name,
    })
    .from(learningAssignments)
    .innerJoin(learningTrainings, eq(learningTrainings.id, learningAssignments.trainingId))
    .where(
      and(
        eq(learningAssignments.orgId, s.actor.orgId),
        isNull(learningAssignments.completedOn),
        isNull(learningAssignments.cancelledOn),
      ),
    );
  let sent = 0;
  for (const row of rows) {
    const person = seats.get(row.personId);
    if (!person) continue;
    const reminder = assignmentReminder(row.dueOn, today, dueSoonDays, repeatDays);
    if (!reminder) continue;
    const told = await each(s, `assignment ${row.id}`, async (s) => {
      if (!(await claim(s, 'assignment', row.id, reminder, today, row.dueOn))) return false;
      const overdue = row.dueOn < today;
      const vars = { training: row.name, due: row.dueOn };
      if (person.userId) {
        await send(s, {
          event: overdue ? learningEvents.overdue : learningEvents.dueSoon,
          recipients: [person.userId],
          vars,
          link: { path: PATHS.mine },
        });
      }
      if (overdue && person.managerUserId) {
        await send(s, {
          event: learningEvents.teamOverdue,
          recipients: [person.managerUserId],
          vars: { person: person.name, ...vars },
          link: { path: PATHS.tracking },
        });
      }
      return true;
    });
    if (told) sent += 1;
  }
  return sent;
}

/** The worker's daily run: certificate expiry and chasing of open training, per organisation. */
export async function runLearningReminders(
  db: Database,
  options: { now?: Date } = {},
): Promise<ReminderResult> {
  const result: ReminderResult = { certificates: 0, assignments: 0 };
  const at = options.now ?? clockNow();
  for (const org of await db.select({ id: orgs.id }).from(orgs)) {
    const run = withScope(db, systemActor(org.id), async (s) => {
      const settings = await readSettings(s);
      if (!settings) return;
      const today = await orgToday(s, at);
      const seats = await seatedPeople(s, today);
      result.certificates += await certificateReminders(s, today, settings.certReminderDays, seats);
      result.assignments += await assignmentReminders(
        s,
        today,
        settings.dueSoonDays,
        settings.overdueRepeatDays,
        seats,
      );
    });
    // One organisation's failure does not stop the next one's reminders.
    await run.catch((error: unknown) => {
      console.warn(`[learning] reminders failed for ${org.id}: ${(error as Error).name}`);
    });
  }
  return result;
}
