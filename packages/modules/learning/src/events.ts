import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of learning and skills. Bodies name the training or certificate and a date;
 * never a score or a certificate number.
 */
const event = (key: string, variables: string[], title: string, body: string) =>
  defineNotificationEvent({
    key: `learning.notice.${key}`,
    variables,
    defaultChannels: ['in_app'],
    english: { title, body },
  });

export const learningEvents = {
  assigned: event(
    'assigned',
    ['training', 'due'],
    'Training assigned to you',
    '{{training}} is due by {{due}}.',
  ),
  dueSoon: event(
    'due_soon',
    ['training', 'due'],
    'Training is due soon',
    '{{training}} is due by {{due}}.',
  ),
  overdue: event(
    'overdue',
    ['training', 'due'],
    'Training is overdue',
    '{{training}} was due on {{due}}. Open your learning to finish it.',
  ),
  teamOverdue: event(
    'team_overdue',
    ['person', 'training', 'due'],
    'Training overdue in your team',
    '{{person}} has not finished {{training}}, which was due on {{due}}.',
  ),
  certificateExpiring: event(
    'certificate_expiring',
    ['certificate', 'date'],
    'Your certificate is about to expire',
    'Your certificate {{certificate}} is valid until {{date}}.',
  ),
  certificateExpired: event(
    'certificate_expired',
    ['certificate', 'date'],
    'Your certificate has expired',
    'Your certificate {{certificate}} was valid until {{date}}.',
  ),
  teamCertificateExpiring: event(
    'team_certificate_expiring',
    ['person', 'certificate', 'date'],
    'A certificate in your team is about to expire',
    'The certificate {{certificate}} of {{person}} is valid until {{date}}.',
  ),
  teamCertificateExpired: event(
    'team_certificate_expired',
    ['person', 'certificate', 'date'],
    'A certificate in your team has expired',
    'The certificate {{certificate}} of {{person}} was valid until {{date}}.',
  ),
  decided: event(
    'decided',
    ['item', 'outcome'],
    'Your record was checked',
    '{{item}} was {{outcome}}. Open your learning to see it.',
  ),
  attemptClosed: event(
    'attempt_closed',
    ['training'],
    'An assessment was changed',
    'A question of the assessment of {{training}} was changed while you had it open. That attempt does not count. Start again when you are ready.',
  ),
  nominated: event(
    'nominated',
    ['training', 'date'],
    'You are booked on a training session',
    '{{training}} on {{date}}.',
  ),
  sessionCancelled: event(
    'session_cancelled',
    ['training', 'date'],
    'A training session was cancelled',
    'The session of {{training}} on {{date}} was cancelled.',
  ),
};
