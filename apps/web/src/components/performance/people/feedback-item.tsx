'use client';

import { Badge, Card } from '@solarhr/ui';
import { Lock, Heart, Lightbulb, Users } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { FeedbackView } from '../hooks';
import { instantDay, personHref } from './format';

/** Which side of the feedback the list is about: who it came from, who it went to, or both. */
export type FeedbackSide = 'received' | 'given' | 'both';

function PersonLink({ personId, name }: { personId: string; name: string }) {
  const t = useTranslations('performanceFeedback.item');
  return (
    <Link
      href={personHref(personId)}
      aria-label={t('openPerson', { name })}
      className="rounded-xs text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
    >
      {name}
    </Link>
  );
}

/**
 * One piece of feedback: kind, who from or to (a link to that person's record), the words, the
 * date and, for what the viewer wrote, whether the receiver's manager may read it.
 *
 * TESTIDS: feedback-item (data-kind, data-via), feedback-item-kind, feedback-item-body,
 * feedback-item-shared
 */
export function FeedbackItem({ item, side }: { item: FeedbackView; side: FeedbackSide }) {
  const t = useTranslations('performanceFeedback.item');
  const tc = useTranslations('performance.common.feedbackKind');
  const showFrom = side !== 'given';
  const showTo = side !== 'received';
  return (
    <Card
      as="li"
      padding="sm"
      className="flex flex-col gap-2"
      data-testid="feedback-item"
      data-kind={item.kind}
      data-via={item.via}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span data-testid="feedback-item-kind">
          <Badge
            tone={item.kind === 'praise' ? 'positive' : 'accent'}
            icon={
              item.kind === 'praise' ? (
                <Heart aria-hidden="true" />
              ) : (
                <Lightbulb aria-hidden="true" />
              )
            }
          >
            {tc(item.kind)}
          </Badge>
        </span>
        <span className="min-w-0 text-callout text-text-2">
          {showFrom && (
            <span className="mr-3">
              {t('from')} <PersonLink personId={item.fromPersonId} name={item.fromName} />
            </span>
          )}
          {showTo && (
            <span>
              {t('to')} <PersonLink personId={item.toPersonId} name={item.toName} />
            </span>
          )}
        </span>
        <time className="ml-auto text-callout text-text-2" dateTime={item.at}>
          {instantDay(item.at)}
        </time>
      </div>
      <p className="whitespace-pre-wrap break-words text-body" data-testid="feedback-item-body">
        {item.body}
      </p>
      {item.via === 'given' && (
        <p
          className="flex items-center gap-1.5 text-callout text-text-2"
          data-testid="feedback-item-shared"
          data-shared={item.shareWithManager}
        >
          {item.shareWithManager ? (
            <Users aria-hidden="true" className="size-3.5 shrink-0" />
          ) : (
            <Lock aria-hidden="true" className="size-3.5 shrink-0" />
          )}
          {item.shareWithManager
            ? t('sharedWithManager')
            : t('onlyReceiver', { name: item.toName })}
        </p>
      )}
      {item.via === 'shared' && (
        <p
          className="flex items-center gap-1.5 text-callout text-text-2"
          data-testid="feedback-item-shared"
          data-shared="true"
        >
          <Users aria-hidden="true" className="size-3.5 shrink-0" />
          {t('sharedAboutManager')}
        </p>
      )}
    </Card>
  );
}
