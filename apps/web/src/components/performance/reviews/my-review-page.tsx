'use client';

import {
  Badge,
  Banner,
  Card,
  Chip,
  EmptyState,
  FormSection,
  Page,
  PageHeader,
  PageSkeleton,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { CycleStatusBadge, StageDates } from './common';
import { NominationsSection } from './nominations-section';
import { ResultSection } from './result-section';
import { SelfSection } from './self-section';

/*
 * TESTIDS: my-review-page, my-review-empty, cycle-switch, cycle-switch-<id>, cycle-status,
 * stage-dates, manager-changed, review-excluded, self-review, self-editor, self-answer-<key>, self-autosave, submit-self, self-submitted,
 * nominations, peer-search, peer-result, nominate-peer, nomination, withdraw-nomination,
 * result-locked, result, final-rating, rating-steps, peer-answer, amendments, acknowledge-form,
 * acknowledge-note, acknowledge, acknowledged
 */

/** The signed-in person's review in a cycle: self review, peers, and (after release) the result. */
export function MyReviewPage() {
  const t = useTranslations('performanceReviews.mine');
  const tc = useTranslations('performance.common');
  const stage = useTranslations('performance.common.stage');
  const errorText = useErrorText();
  const [cycleId, setCycleId] = useState<string | null>(null);
  const query = trpc.performance.reviews.mine.useQuery(cycleId ? { cycleId } : undefined, {
    retry: false,
    refetchOnWindowFocus: false,
    placeholderData: (previous) => previous,
  });

  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!query.data) {
    return (
      <Page>
        <PageHeader title={t('title')} />
        <LoadError query={query} title={errorText(query.error)} />
      </Page>
    );
  }
  const { cycles, review } = query.data;
  // A failed refresh keeps what was loaded, with the error above it.
  const stale = query.isError && <LoadError query={query} title={errorText(query.error)} />;
  if (!review) {
    return (
      <Page>
        <div data-testid="my-review-page">
          <PageHeader title={t('title')} subtitle={t('subtitle')} />
          {stale}
          <div data-testid="my-review-empty">
            <EmptyState
              illustration="documents"
              title={t('emptyTitle')}
              description={t('emptyText')}
            />
          </div>
        </div>
      </Page>
    );
  }

  return (
    <Page>
      <div data-testid="my-review-page">
        <PageHeader
          title={t('title')}
          subtitle={review.cycle.name}
          meta={
            <>
              <CycleStatusBadge status={review.cycle.status} />
              <Badge tone="neutral" icon={false}>
                {t('stageNow', { stage: stage(review.cycle.stage) })}
              </Badge>
            </>
          }
        />
        {stale}

        {cycles.length > 1 && (
          <div
            role="group"
            aria-label={t('cycleSwitch')}
            className="mb-6 flex flex-wrap gap-2"
            data-testid="cycle-switch"
          >
            {cycles.map((c) => (
              <Chip
                key={c.id}
                selected={c.id === review.cycle.id}
                onSelectedChange={() => setCycleId(c.id)}
                data-testid={`cycle-switch-${c.id}`}
              >
                {c.name}
              </Chip>
            ))}
          </div>
        )}

        <Card padding="md" className="mb-6">
          <StageDates cycle={review.cycle} />
        </Card>

        <div className="mb-6 flex flex-col gap-3">
          {review.managerChanged && (
            <div data-testid="manager-changed">
              <Banner
                tone="info"
                title={tc('managerChanged', {
                  manager: review.managerName ?? '—',
                  current: review.currentManagerName ?? '—',
                })}
              />
            </div>
          )}
          {review.state === 'excluded' && (
            <div data-testid="review-excluded">
              <Banner tone="warning" title={t('excludedTitle')}>
                {review.excludedReason ?? t('excludedNoReason')}
              </Banner>
            </div>
          )}
        </div>

        {review.state === 'active' && (
          <>
            <FormSection title={t('selfTitle')} description={t('selfText')}>
              <SelfSection review={review} />
            </FormSection>
            <FormSection title={t('peersTitle')} description={t('peersText')}>
              <NominationsSection review={review} />
            </FormSection>
            <FormSection title={t('managerTitle')} description={t('managerText')}>
              <ResultSection review={review} />
            </FormSection>
          </>
        )}
      </div>
    </Page>
  );
}
