import { and, eq, inArray, isNull, sql } from '@solarhr/db/orm';
import {
  performanceCycles,
  performancePeerNominations,
  performanceReviewInputs,
  performanceReviews,
  people,
  type Database,
} from '@solarhr/db';
import { notify, systemActor, withScope, type ScopedSession } from '@solarhr/core';
import { now as clockNow } from './clock';
import { orgToday } from './context';
import { performanceEvents } from './events';
import type { CycleStage } from './constants';
import { remindersDue } from './pure';

/*
 * Reminders for the stages of an open cycle: sent `reminderDays` before a due date, on it and the
 * day after, only to the people who still owe that stage. Each reminder is recorded on the cycle
 * (`reminders_sent`) by a conditional update before it is sent, so a repeat sweep or a second worker
 * sends nothing twice.
 */

const WORDS: Record<CycleStage, string> = {
  self: 'self review',
  peer: 'peer feedback',
  manager: 'manager review',
  calibration: 'calibration',
  release: 'release',
};

async function usersOf(s: ScopedSession, personIds: string[]): Promise<string[]> {
  if (personIds.length === 0) return [];
  const rows = await s.tx
    .select({ userId: people.userId })
    .from(people)
    .where(and(eq(people.orgId, s.actor.orgId), inArray(people.id, personIds)));
  return rows.map((r) => r.userId).filter((u): u is string => !!u);
}

async function owing(
  s: ScopedSession,
  cycleId: string,
  stage: CycleStage,
  openedBy: string | null,
): Promise<string[]> {
  switch (stage) {
    case 'self': {
      const rows = await s.tx
        .select({ personId: performanceReviews.personId })
        .from(performanceReviews)
        .where(
          and(
            eq(performanceReviews.cycleId, cycleId),
            eq(performanceReviews.state, 'active'),
            isNull(performanceReviews.selfSubmittedAt),
          ),
        );
      return usersOf(
        s,
        rows.map((r) => r.personId),
      );
    }
    case 'manager': {
      const rows = await s.tx
        .select({ managerPersonId: performanceReviews.managerPersonId })
        .from(performanceReviews)
        .where(
          and(
            eq(performanceReviews.cycleId, cycleId),
            eq(performanceReviews.state, 'active'),
            isNull(performanceReviews.managerSubmittedAt),
          ),
        );
      return usersOf(s, [
        ...new Set(rows.map((r) => r.managerPersonId).filter((x): x is string => !!x)),
      ]);
    }
    case 'peer': {
      const asked = await s.tx
        .select({
          reviewId: performancePeerNominations.reviewId,
          peer: performancePeerNominations.peerPersonId,
        })
        .from(performancePeerNominations)
        .where(
          and(
            eq(performancePeerNominations.cycleId, cycleId),
            eq(performancePeerNominations.status, 'approved'),
          ),
        );
      const done = await s.tx
        .select({
          reviewId: performanceReviewInputs.reviewId,
          author: performanceReviewInputs.authorPersonId,
        })
        .from(performanceReviewInputs)
        .where(
          and(
            eq(performanceReviewInputs.cycleId, cycleId),
            eq(performanceReviewInputs.kind, 'peer'),
            eq(performanceReviewInputs.status, 'submitted'),
          ),
        );
      const owingPeers = asked
        .filter((a) => !done.some((d) => d.reviewId === a.reviewId && d.author === a.peer))
        .map((a) => a.peer);
      return usersOf(s, [...new Set(owingPeers)]);
    }
    default:
      return openedBy ? [openedBy] : [];
  }
}

export async function runPerformanceReminders(
  db: Database,
  options: { now?: Date } = {},
): Promise<{ sent: number }> {
  const at = options.now ?? clockNow();
  const orgs = await db
    .selectDistinct({ orgId: performanceCycles.orgId })
    .from(performanceCycles)
    .where(inArray(performanceCycles.status, ['open', 'calibration']));
  let sent = 0;
  for (const { orgId } of orgs) {
    await withScope(db, systemActor(orgId), async (s) => {
      const today = await orgToday(s, at);
      const cycles = await s.tx
        .select()
        .from(performanceCycles)
        .where(
          and(
            eq(performanceCycles.orgId, orgId),
            inArray(performanceCycles.status, ['open', 'calibration']),
          ),
        );
      for (const cycle of cycles) {
        const stages: CycleStage[] =
          cycle.status === 'open' ? ['self', 'peer', 'manager'] : ['calibration'];
        for (const due of remindersDue(cycle, today, stages)) {
          const claimed = await s.tx
            .update(performanceCycles)
            .set({
              remindersSent: sql`${performanceCycles.remindersSent} || ${JSON.stringify([due.key])}::jsonb`,
            })
            .where(
              and(
                eq(performanceCycles.id, cycle.id),
                sql`not (${performanceCycles.remindersSent} ? ${due.key})`,
              ),
            )
            .returning({ id: performanceCycles.id });
          if (claimed.length === 0) continue;
          const recipients = await owing(s, cycle.id, due.stage, cycle.openedBy);
          const result = await notify(s, {
            event: performanceEvents.reminder,
            recipients,
            vars: { cycle: cycle.name, stage: WORDS[due.stage], due: due.dueOn },
            link: {
              path:
                due.stage === 'manager'
                  ? '/staff/performance/team'
                  : '/staff/performance/reviews/mine',
            },
          });
          sent += result.inApp;
        }
      }
    });
  }
  return { sent };
}
