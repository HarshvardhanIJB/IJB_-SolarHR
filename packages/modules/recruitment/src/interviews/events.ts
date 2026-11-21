import { defineNotificationEvent } from '@solarhr/core';

/** Notification events of interviews and scorecards (WP-15). Panel members and HR are told in the app. */
export const interviewEvents = {
  scheduled: defineNotificationEvent({
    key: 'recruitment.interview.scheduled',
    variables: ['candidateName', 'roundName', 'when', 'openingTitle'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Interview scheduled',
      body: 'You are on the panel for {{roundName}} with {{candidateName}} ({{openingTitle}}) on {{when}}.',
    },
  }),
  rescheduled: defineNotificationEvent({
    key: 'recruitment.interview.rescheduled',
    variables: ['candidateName', 'roundName', 'when', 'openingTitle'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Interview moved',
      body: '{{roundName}} with {{candidateName}} ({{openingTitle}}) is now on {{when}}.',
    },
  }),
  cancelled: defineNotificationEvent({
    key: 'recruitment.interview.cancelled',
    variables: ['candidateName', 'roundName', 'when', 'openingTitle'],
    defaultChannels: ['in_app', 'email'],
    english: {
      title: 'Interview cancelled',
      body: '{{roundName}} with {{candidateName}} ({{openingTitle}}) planned for {{when}} is cancelled.',
    },
  }),
  candidateReplied: defineNotificationEvent({
    key: 'recruitment.interview.candidate_replied',
    variables: ['candidateName', 'roundName', 'answer'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Candidate replied',
      body: '{{candidateName}}: {{answer}} for {{roundName}}.',
    },
  }),
  allSubmitted: defineNotificationEvent({
    key: 'recruitment.interview.all_submitted',
    variables: ['candidateName', 'roundName', 'openingTitle'],
    defaultChannels: ['in_app'],
    english: {
      title: 'All scorecards are in',
      body: 'Every panel member has submitted for {{roundName}} with {{candidateName}} ({{openingTitle}}).',
    },
  }),
  decisionApplied: defineNotificationEvent({
    key: 'recruitment.decision.applied',
    variables: ['candidateName', 'openingTitle', 'outcome'],
    defaultChannels: ['in_app'],
    english: {
      title: 'Hiring decision recorded',
      body: 'The decision for {{candidateName}} ({{openingTitle}}) was {{outcome}}.',
    },
  }),
};
