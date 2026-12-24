import { grantsFor, type ScopedSession } from '@solarhr/core';
import { holdsOrgWide, orgToday } from './context';
import type { EngagementPermission } from './permissions';

export interface EngagementAccess {
  /** The organisation's date, for date fields. */
  today: string;
  canGive: boolean;
  canModerate: boolean;
  canReadResults: boolean;
  canWriteAnnouncements: boolean;
  canPublishPolicy: boolean;
  canSetSurveys: boolean;
}

const hasAny = (s: ScopedSession, permission: EngagementPermission) =>
  grantsFor(s.actor, permission).length > 0;

/** Which actions the screens offer the caller. The server checks each again when it is taken. */
export async function engagementAccess(s: ScopedSession): Promise<EngagementAccess> {
  const has = (permission: EngagementPermission) => holdsOrgWide(s.actor, permission);
  return {
    today: await orgToday(s),
    canGive: hasAny(s, 'engagement.kudos.give'),
    canModerate: has('engagement.kudos.moderate'),
    canReadResults: has('engagement.survey.results'),
    canWriteAnnouncements: has('engagement.announcement.manage'),
    canPublishPolicy: has('engagement.policy.publish'),
    canSetSurveys: has('engagement.settings.manage'),
  };
}
