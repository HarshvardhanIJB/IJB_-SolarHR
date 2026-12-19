'use client';

import { Banner, Button, CollectionPage, EmptyState, Skeleton, TabPanel, Tabs } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import type { FeedbackView } from '../hooks';
import { FeedbackItem, type FeedbackSide } from './feedback-item';
import { GiveFeedbackSheet } from './give-feedback';

/** Says in plain words who reads feedback: used on every screen that shows or sends it. */
export function FeedbackPrivacy() {
  const t = useTranslations('performanceFeedback.privacy');
  return (
    <Banner tone="info" title={t('title')}>
      <span data-testid="feedback-privacy-text">{t('text')}</span>
    </Banner>
  );
}

export function FeedbackList({
  items,
  side,
  label,
}: {
  items: FeedbackView[];
  side: FeedbackSide;
  label: string;
}) {
  return (
    <ul aria-label={label} className="flex flex-col gap-3" data-testid="feedback-list">
      {items.map((item) => (
        <FeedbackItem key={`${item.id}-${item.via}`} item={item} side={side} />
      ))}
    </ul>
  );
}

/**
 * My feedback: what I received and what I gave, and the way to give some.
 *
 * TESTIDS: feedback-page, feedback-give, feedback-tab-received, feedback-tab-given,
 * feedback-empty-received, feedback-empty-given, feedback-privacy-text, feedback-list, feedback-item
 */
export function FeedbackPage() {
  const t = useTranslations('performanceFeedback.feedback');
  const errorText = useErrorText();
  const mine = trpc.performance.feedback.mine.useQuery(undefined, { retry: false });
  const [giving, setGiving] = useState(false);
  const [tab, setTab] = useState('received');

  const received = mine.data?.received ?? [];
  const given = mine.data?.given ?? [];
  const giveButton = (primary: boolean) => (
    <Button
      variant={primary ? 'primary' : 'secondary'}
      leading={<Plus aria-hidden="true" />}
      onClick={() => setGiving(true)}
      data-testid={primary ? 'feedback-give' : 'feedback-give-empty'}
    >
      {t('give')}
    </Button>
  );

  return (
    <div data-testid="feedback-page">
      <CollectionPage
        header={{ title: t('title'), subtitle: t('subtitle'), actions: giveButton(true) }}
        above={
          <div className="flex flex-col gap-3">
            <FeedbackPrivacy />
            {mine.isError && <LoadError query={mine} title={errorText(mine.error)} />}
          </div>
        }
        table={
          mine.isLoadingError ? null : mine.isLoading ? (
            <div role="status" aria-label={t('loading')} className="flex flex-col gap-3">
              <Skeleton className="h-24" rounded="card" />
              <Skeleton className="h-24" rounded="card" />
              <Skeleton className="h-24" rounded="card" />
            </div>
          ) : (
            <Tabs
              aria-label={t('tabsLabel')}
              value={tab}
              onValueChange={setTab}
              items={[
                { value: 'received', label: t('received'), count: received.length },
                { value: 'given', label: t('given'), count: given.length },
              ]}
            >
              <TabPanel value="received" data-testid="feedback-tab-received">
                {received.length === 0 ? (
                  <div data-testid="feedback-empty-received">
                    <EmptyState
                      illustration="inbox"
                      title={t('emptyReceivedTitle')}
                      description={t('emptyReceivedText')}
                    />
                  </div>
                ) : (
                  <FeedbackList items={received} side="received" label={t('received')} />
                )}
              </TabPanel>
              <TabPanel value="given" data-testid="feedback-tab-given">
                {given.length === 0 ? (
                  <div data-testid="feedback-empty-given">
                    <EmptyState
                      illustration="people"
                      title={t('emptyGivenTitle')}
                      description={t('emptyGivenText')}
                      action={giveButton(false)}
                    />
                  </div>
                ) : (
                  <FeedbackList items={given} side="given" label={t('given')} />
                )}
              </TabPanel>
            </Tabs>
          )
        }
      />
      <GiveFeedbackSheet open={giving} onOpenChange={setGiving} />
    </div>
  );
}
