import type { ScopedSession } from '@solarhr/core';
import { hasPermission } from '@solarhr/core';
import { myAnnouncements } from './announcements';
import { recognitionFeed, type FeedItem } from './kudos';
import { mySurveys } from './surveys';

/*
 * What the home page shows of this module, each part under the viewer's own permission. The page
 * asks for it separately from its own load, so that load's query budget is untouched.
 */

export interface EngagementWork {
  surveys: { id: string; title: string; closesOn: string }[];
  acknowledgements: { id: string; title: string; dueOn: string | null }[];
}

export async function engagementWork(s: ScopedSession): Promise<EngagementWork> {
  const out: EngagementWork = { surveys: [], acknowledgements: [] };
  if (hasPermission(s.actor, 'engagement.survey.answer')) {
    out.surveys = (await mySurveys(s))
      .filter((x) => !x.answered)
      .map(({ id, title, closesOn }) => ({ id, title, closesOn }));
  }
  if (hasPermission(s.actor, 'engagement.announcement.read')) {
    out.acknowledgements = (await myAnnouncements(s))
      .filter((a) => a.mustAcknowledge && !a.acknowledgedOn)
      .map(({ id, title, ackDueOn }) => ({ id, title, dueOn: ackDueOn }));
  }
  return out;
}

export interface HomeRecognition {
  items: FeedItem[];
  canGive: boolean;
}

export async function homeRecognition(s: ScopedSession): Promise<HomeRecognition | null> {
  if (!hasPermission(s.actor, 'engagement.kudos.read')) return null;
  return {
    // A hidden note is moderation's business, not the home page's, even for a moderator.
    items: (await recognitionFeed(s, { limit: 12 })).filter((i) => !i.hiddenReason).slice(0, 4),
    canGive: hasPermission(s.actor, 'engagement.kudos.give'),
  };
}

export interface HomeEngagement {
  work: EngagementWork;
  recognition: HomeRecognition | null;
}

export async function homeEngagement(s: ScopedSession): Promise<HomeEngagement> {
  return { work: await engagementWork(s), recognition: await homeRecognition(s) };
}
