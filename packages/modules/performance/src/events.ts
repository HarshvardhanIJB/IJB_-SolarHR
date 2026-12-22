import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the performance module. Bodies carry the name of the cycle or of the person
 * the action is about, never a rating, a goal figure or anything somebody wrote.
 */
const event = (key: string, variables: string[], title: string, body: string) =>
  defineNotificationEvent({
    key: `performance.review.${key}`,
    variables,
    defaultChannels: ['in_app'],
    english: { title, body },
  });

const goalEvent = (key: string, title: string, body: string) =>
  defineNotificationEvent({
    key: `performance.goal.${key}`,
    variables: ['cycle'],
    defaultChannels: ['in_app'],
    english: { title, body },
  });

export const performanceEvents = {
  goalAddedAfterLock: goalEvent(
    'added_after_lock',
    'A goal was added for you',
    'A goal was added for you after the lock date of {{cycle}}. Open it to read why.',
  ),
  goalChangedAfterLock: goalEvent(
    'changed_after_lock',
    'Your goal was changed',
    'One of your goals was changed after the lock date of {{cycle}}. Open it to read why.',
  ),
  cycleOpened: event(
    'cycle_opened',
    ['cycle'],
    'A review cycle has opened',
    'The review cycle {{cycle}} has opened. Write your self review and nominate your peers.',
  ),
  peerAsked: event(
    'peer_asked',
    ['cycle', 'person'],
    'You were asked for peer feedback',
    '{{person}} asked you for feedback in the review cycle {{cycle}}. Open it to answer.',
  ),
  peerDecided: event(
    'peer_decided',
    ['cycle'],
    'Your peers were decided',
    'Your manager decided the peers you nominated in the review cycle {{cycle}}.',
  ),
  nominationsToApprove: event(
    'nominations_to_approve',
    ['cycle', 'person'],
    'Peers to approve',
    '{{person}} nominated peers in the review cycle {{cycle}}. Approve or decline them.',
  ),
  reminder: event(
    'reminder',
    ['cycle', 'stage', 'due'],
    'A review step is due',
    'The {{stage}} step of the review cycle {{cycle}} is due on {{due}}.',
  ),
  released: event(
    'released',
    ['cycle'],
    'Your review is ready',
    'The results of the review cycle {{cycle}} were released. Open your review and acknowledge it.',
  ),
  amended: event(
    'amended',
    ['cycle'],
    'Your review was amended',
    'HR amended your released review in the cycle {{cycle}}. Open it to see what changed.',
  ),
  feedbackReceived: event(
    'feedback_received',
    ['person'],
    'You received feedback',
    '{{person}} gave you feedback. Open your feedback to read it.',
  ),
};
