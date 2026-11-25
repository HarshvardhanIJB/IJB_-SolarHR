import { defineNotificationEvent } from '@solarhr/core';

/*
 * Notification events of the expenses module, one per stage a claim reaches, each with its own words
 * (registered as `notifications.<key>.title|body`). Bodies carry the claim's reference only: never an
 * amount or anything about the person. The screens show the detail.
 */
const stage = (key: string, title: string, body: string) =>
  defineNotificationEvent({
    key: `expenses.claim.${key}`,
    variables: ['serial'],
    defaultChannels: ['in_app'],
    english: { title, body },
  });

export const expenseEvents = {
  approved: stage(
    'approved',
    'Your expense claim was approved',
    'Your expense claim {{serial}} was approved. Open it to see the trail.',
  ),
  rejected: stage(
    'rejected',
    'Your expense claim was rejected',
    'Your expense claim {{serial}} was rejected. Open it to see why.',
  ),
  sent_back: stage(
    'sent_back',
    'Your expense claim was sent back',
    'Your expense claim {{serial}} was sent back to you. Open it to see what to correct.',
  ),
  withdrawn: stage(
    'withdrawn',
    'Your expense claim was withdrawn',
    'Your expense claim {{serial}} was withdrawn.',
  ),
  paid: stage(
    'paid',
    'Your expense claim was paid',
    'Your expense claim {{serial}} was paid. Open it to see how and when.',
  ),
  paid_salary: stage(
    'paid_salary',
    'Your expense claim was paid with salary',
    'Your expense claim {{serial}} was paid with this month’s salary.',
  ),
  pay_held: stage(
    'pay_held',
    'Your expense claim is waiting',
    'Your expense claim {{serial}} is waiting: your pay for this month is on hold. It is paid when the held pay is released.',
  ),
  bills_verified: stage(
    'bills_verified',
    'The bills of your expense claim were checked',
    'The bills of your expense claim {{serial}} were checked. Open it to see the result.',
  ),
  raised: stage(
    'raised',
    'An expense claim was raised for you',
    'An expense claim {{serial}} was raised on your behalf. Open it to see what was claimed.',
  ),
};

export type ClaimStage = Exclude<keyof typeof expenseEvents, 'raised'>;
