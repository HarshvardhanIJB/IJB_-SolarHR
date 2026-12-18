import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the travel module, one per stage a trip reaches, each with its own words
 * (registered as `notifications.<key>.title|body`). Bodies carry the trip's reference only: never an
 * amount or anything about the person. The screens show the detail.
 */
const stage = (key: string, title: string, body: string) =>
  defineNotificationEvent({
    key: `travel.trip.${key}`,
    variables: ['serial'],
    defaultChannels: ['in_app'],
    english: { title, body },
  });

export const tripEvents = {
  approved: stage(
    'approved',
    'Your trip was approved',
    'Your trip {{serial}} was approved. Open it to see the next step.',
  ),
  rejected: stage(
    'rejected',
    'Your trip was rejected',
    'Your trip {{serial}} was rejected. Open it to see why.',
  ),
  sent_back: stage(
    'sent_back',
    'Your trip was sent back',
    'Your trip {{serial}} was sent back to you. Open it to see what to correct.',
  ),
  cancelled: stage('cancelled', 'Your trip was cancelled', 'Your trip {{serial}} was cancelled.'),
  advance_paid: stage(
    'advance_paid',
    'Your travel advance was paid',
    'The advance for your trip {{serial}} was paid. Open it to see how and when.',
  ),
  settled: stage(
    'settled',
    'Your trip was settled',
    'Your trip {{serial}} is settled: nothing more to pay either way.',
  ),
  balance_paid: stage(
    'balance_paid',
    'The balance of your trip was paid',
    'A payment was recorded for the balance of your trip {{serial}}.',
  ),
  actuals_approved: stage(
    'actuals_approved',
    'Your trip’s actuals were approved',
    'The actuals of your trip {{serial}} were approved.',
  ),
  actuals_sent_back: stage(
    'actuals_sent_back',
    'Your trip’s actuals were sent back',
    'The actuals of your trip {{serial}} were sent back. Open it to see why and hand them in again.',
  ),
  refund_due: stage(
    'refund_due',
    'A refund is due on your trip',
    'Payroll took more than was owed on your trip {{serial}}. The difference is paid back to you.',
  ),
  settlement_ready: stage(
    'settlement_ready',
    'The settlement of your trip is ready',
    'The settlement of your trip {{serial}} was worked out. Open it to see what is paid or recovered.',
  ),
};

export type TripStage = keyof typeof tripEvents;
