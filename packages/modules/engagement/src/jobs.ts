import { and, eq, inArray, isNull, lte, ne } from '@solarhr/db/orm';
import {
  engagementAnnouncementReads,
  engagementAnnouncements,
  engagementPolicyPublications,
  engagementSurveys,
  joiningAcknowledgements,
  joiningPolicies,
  orgs,
  type Database,
} from '@solarhr/db';
import { systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { announce, isLive } from './announcements';
import { peopleIn } from './audience';
import { now as clockNow } from './clock';
import { orgToday, peopleOn, type Person } from './context';
import { LINKS, engagementEvents, tell } from './events';
import { askAudience, versionNow } from './policies';
import { daysBetween } from './pure/dates';
import { loadSettings } from './settings';
import {
  announceSurvey,
  countAnswers,
  namedAnswerers,
  openNextRuns,
  settleSurvey,
} from './surveys';

/*
 * What the calendar does: surveys open and close, pulses come round again, announcements go out,
 * a published policy asks its new people and new versions, and people who owe something are
 * reminded. Safe to run as often as wanted: each step records that it was done. Logs carry counts.
 */

export interface EngagementRun {
  opened: number;
  asked: number;
  reminded: number;
}

const due = (last: string | null, since: string, today: string, every: number) =>
  daysBetween(last ?? since, today) >= every;

async function surveys(
  s: ScopedSession,
  today: string,
  everyone: Map<string, Person>,
  every: number,
  run: EngagementRun,
) {
  const rows = await s.tx
    .select()
    .from(engagementSurveys)
    .where(
      and(
        eq(engagementSurveys.orgId, s.actor.orgId),
        inArray(engagementSurveys.status, ['scheduled', 'open']),
      ),
    )
    .for('update');
  for (const row of rows) {
    const settled = await settleSurvey(s, row, today);
    if (settled.status !== 'open') continue;
    await countAnswers(s, settled, today);
    // Opened by this run, or by somebody's answer or reading before it.
    if (settled.announcedOn === null) {
      run.opened += 1;
      await announceSurvey(s, settled, everyone, today);
      continue;
    }
    if (!due(settled.lastRemindedOn, settled.opensOn, today, every)) continue;
    // An anonymous survey reminds everyone it asked: who has answered is not read, and no notice
    // or e-mail row depends on it.
    const answered = settled.anonymous ? new Set<string>() : await namedAnswerers(s, settled.id);
    const owing = peopleIn(everyone, settled.audience).filter((p) => !answered.has(p.personId));
    await s.tx
      .update(engagementSurveys)
      .set({ lastRemindedOn: today })
      .where(eq(engagementSurveys.id, settled.id));
    await tell(
      s,
      settled.anonymous ? engagementEvents.surveyReminderAll : engagementEvents.surveyReminder,
      owing.map((p) => p.userId),
      { survey: settled.title, due: settled.closesOn },
      LINKS.survey(settled.id),
    );
    run.reminded += owing.length;
  }
  run.opened += await openNextRuns(s, today);
}

async function announcements(
  s: ScopedSession,
  today: string,
  everyone: Map<string, Person>,
  every: number,
  run: EngagementRun,
) {
  const rows = await s.tx
    .select()
    .from(engagementAnnouncements)
    .where(
      and(
        eq(engagementAnnouncements.orgId, s.actor.orgId),
        eq(engagementAnnouncements.status, 'published'),
        lte(engagementAnnouncements.publishOn, today),
      ),
    )
    .for('update');
  for (const row of rows) {
    if (!isLive(row, today)) continue;
    if (row.announcedOn === null) {
      await announce(s, row, everyone, today);
      continue;
    }
    if (!row.mustAcknowledge || !due(row.lastRemindedOn, row.announcedOn, today, every)) continue;
    const done = new Set(
      (
        await s.tx
          .select()
          .from(engagementAnnouncementReads)
          .where(eq(engagementAnnouncementReads.announcementId, row.id))
      )
        .filter((r) => r.acknowledgedAt)
        .map((r) => r.personId),
    );
    const owing = peopleIn(everyone, row.audience).filter((p) => !done.has(p.personId));
    await s.tx
      .update(engagementAnnouncements)
      .set({ lastRemindedOn: today })
      .where(eq(engagementAnnouncements.id, row.id));
    await tell(
      s,
      engagementEvents.announcementReminder,
      owing.map((p) => p.userId),
      { announcement: row.title },
      LINKS.announcement(row.id),
    );
    run.reminded += owing.length;
  }
}

async function policies(
  s: ScopedSession,
  today: string,
  everyone: Map<string, Person>,
  every: number,
  run: EngagementRun,
) {
  const rows = await s.tx
    .select()
    .from(engagementPolicyPublications)
    .where(
      and(
        eq(engagementPolicyPublications.orgId, s.actor.orgId),
        eq(engagementPolicyPublications.status, 'active'),
      ),
    )
    .for('update');
  for (const publication of rows) {
    run.asked += await askAudience(s, publication, everyone, today);
    if (publication.lastRemindedOn && daysBetween(publication.lastRemindedOn, today) < every) {
      continue;
    }
    // Overdue requests of employees for the version in force; an older one is history, and a
    // joiner's own are the joining module's to chase.
    const version = await versionNow(s, publication.policyKey, today);
    if (!version) continue;
    const overdue = await s.tx
      .select({
        personId: joiningAcknowledgements.personId,
        dueDate: joiningAcknowledgements.dueDate,
        title: joiningPolicies.title,
      })
      .from(joiningAcknowledgements)
      .innerJoin(joiningPolicies, eq(joiningPolicies.id, joiningAcknowledgements.policyId))
      .where(
        and(
          eq(joiningPolicies.orgId, s.actor.orgId),
          eq(joiningPolicies.key, publication.policyKey),
          eq(joiningAcknowledgements.policyVersionId, version),
          ne(joiningAcknowledgements.status, 'signed'),
          isNull(joiningAcknowledgements.joiningId),
        ),
      );
    let told = 0;
    for (const row of overdue) {
      const person = everyone.get(row.personId);
      if (!person || !row.dueDate || row.dueDate >= today) continue;
      await tell(
        s,
        engagementEvents.policyReminder,
        [person.userId],
        { policy: row.title, due: row.dueDate },
        LINKS.company,
      );
      told += 1;
    }
    if (told > 0) {
      await s.tx
        .update(engagementPolicyPublications)
        .set({ lastRemindedOn: today })
        .where(eq(engagementPolicyPublications.id, publication.id));
      run.reminded += told;
    }
  }
}

export async function runEngagementJobs(
  db: Database,
  options: { now?: Date } = {},
): Promise<EngagementRun> {
  const run: EngagementRun = { opened: 0, asked: 0, reminded: 0 };
  const all = await db.select({ id: orgs.id }).from(orgs);
  for (const org of all) {
    await withScope(db, systemActor(org.id), async (s) => {
      const today = await orgToday(s, options.now ?? clockNow());
      const everyone = await peopleOn(s, today);
      const { reminderEveryDays: every } = await loadSettings(s);
      await surveys(s, today, everyone, every, run);
      await announcements(s, today, everyone, every, run);
      await policies(s, today, everyone, every, run);
    });
  }
  return run;
}
