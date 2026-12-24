import {
  ValidationError,
  defineNotificationEvent,
  notify,
  type ScopedSession,
} from '@solarhr/core';

/*
 * Notices of this module. They name the thing and at most a colleague, never an answer, and none is
 * sent because somebody answered a survey.
 */
const event = (key: string, variables: string[], title: string, body: string) =>
  defineNotificationEvent({
    key: `engagement.${key}`,
    variables,
    defaultChannels: ['in_app'],
    english: { title, body },
  });

export const engagementEvents = {
  kudos: event(
    'kudos.received',
    ['person'],
    'You were thanked',
    '{{person}} thanked you. Read it on your home page.',
  ),
  awardAnnounced: event(
    'award.announced',
    ['award'],
    'You received an award',
    'You received the award {{award}}. It is on your home page.',
  ),
  surveyOpened: event(
    'survey.opened',
    ['survey', 'due'],
    'A survey is waiting for you',
    '{{survey}} is open until {{due}}. It takes a few minutes.',
  ),
  surveyReminder: event(
    'survey.reminder',
    ['survey', 'due'],
    'A survey closes soon',
    '{{survey}} is open until {{due}} and you have not answered it.',
  ),
  // For an anonymous survey: to everyone asked, so that no notice row depends on who has answered.
  surveyReminderAll: event(
    'survey.reminder_all',
    ['survey', 'due'],
    'A survey closes soon',
    '{{survey}} is open until {{due}}. If you have already answered, thank you.',
  ),
  announcement: event(
    'announcement.published',
    ['announcement'],
    'New announcement',
    '{{announcement}}',
  ),
  announcementReminder: event(
    'announcement.reminder',
    ['announcement'],
    'Please acknowledge',
    'You have not yet acknowledged: {{announcement}}',
  ),
  policyReminder: event(
    'policy.reminder',
    ['policy', 'due'],
    'A policy is waiting for your signature',
    '{{policy}} is still not signed. It was due on {{due}}.',
  ),
};

/**
 * Sends a notice. A title a person typed that looks like an identifier or a salary figure is
 * replaced by a general word rather than failing the action that sent it.
 */
export async function tell(
  s: ScopedSession,
  eventDef: (typeof engagementEvents)[keyof typeof engagementEvents],
  recipients: (string | null)[],
  vars: Record<string, string>,
  link: string,
): Promise<void> {
  const to = recipients.filter((r): r is string => Boolean(r));
  if (to.length === 0) return;
  try {
    await notify(s, { event: eventDef, recipients: to, vars, link: { path: link } });
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    const safe = Object.fromEntries(
      Object.entries(vars).map(([k, v]) => [k, k === 'due' ? v : 'Open it to read']),
    );
    await notify(s, { event: eventDef, recipients: to, vars: safe, link: { path: link } });
  }
}

export const LINKS = {
  home: '/staff',
  surveys: '/staff/surveys',
  survey: (id: string) => `/staff/surveys/${id}`,
  announcements: '/staff/announcements',
  announcement: (id: string) => `/staff/announcements/${id}`,
  company: '/staff/company',
  person: (id: string) => `/staff/recognition/${id}`,
};
