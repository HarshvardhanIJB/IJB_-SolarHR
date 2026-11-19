'use client';

import {
  Banner,
  Button,
  CheckDraw,
  EmptyState,
  ProgressBar,
  ProgressRing,
  Skeleton,
  SkeletonRow,
  SkeletonText,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Row, Specimen, SpecimenGrid } from '../specimen';

export function FeedbackGroup() {
  const t = useTranslations('showcase.g.feedback');
  const [banner, setBanner] = useState(true);
  const [progress, setProgress] = useState(0.62);
  const [done, setDone] = useState(0);
  return (
    <SpecimenGrid>
      <Specimen
        title={t('toast.title')}
        description={t('toast.description')}
        notes={t('toast.notes')}
      >
        <Row>
          <Button onClick={() => toast({ title: t('toast.saved'), tone: 'positive' })}>
            {t('toast.success')}
          </Button>
          <Button
            onClick={() =>
              toast({
                title: t('toast.moved'),
                description: t('toast.movedBody'),
                action: {
                  label: t('toast.undo'),
                  onClick: () => toast({ title: t('toast.undone'), tone: 'info' }),
                },
              })
            }
          >
            {t('toast.withUndo')}
          </Button>
          <Button
            onClick={() =>
              toast({
                title: t('toast.failed'),
                description: t('toast.failedBody'),
                tone: 'negative',
              })
            }
          >
            {t('toast.error')}
          </Button>
        </Row>
      </Specimen>
      <Specimen title={t('banner.title')} description={t('banner.description')}>
        <div className="flex flex-col gap-3">
          <Banner
            show={banner}
            tone="warning"
            title={t('banner.pfTitle')}
            onDismiss={() => setBanner(false)}
            action={<Button size="sm">{t('banner.review')}</Button>}
          >
            {t('banner.pfBody')}
          </Banner>
          {!banner && (
            <Button size="sm" variant="ghost" onClick={() => setBanner(true)}>
              {t('banner.restore')}
            </Button>
          )}
          <Banner tone="info" title={t('banner.info')} />
          <Banner tone="positive" title={t('banner.positive')} />
          <Banner tone="negative" title={t('banner.negative')}>
            {t('banner.negativeBody')}
          </Banner>
        </div>
      </Specimen>
      <Specimen title={t('progress.title')} description={t('progress.description')}>
        <Row>
          <ProgressRing value={progress} size={72} label={t('progress.profile')}>
            <span className="num text-headline">{Math.round(progress * 100)}%</span>
          </ProgressRing>
          <ProgressRing value={1} tone="positive" label={t('progress.complete')} size={48} />
          <ProgressRing value={0.25} label={t('progress.quarter')} size={40} stroke={4} />
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setProgress((p) => Math.max(0, p - 0.15))}>
              −
            </Button>
            <Button size="sm" onClick={() => setProgress((p) => Math.min(1, p + 0.15))}>
              +
            </Button>
          </div>
        </Row>
        <Row label={t('progress.bar')}>
          <div className="flex w-full flex-col gap-3">
            <ProgressBar value={progress} label={t('progress.upload')} />
            <ProgressBar value={0.9} tone="warning" label={t('progress.budget')} />
          </div>
        </Row>
      </Specimen>
      <Specimen title={t('success.title')} description={t('success.description')}>
        <div className="flex items-center gap-4">
          <CheckDraw key={done} label={t('success.label')} />
          <Button onClick={() => setDone((d) => d + 1)}>{t('success.replay')}</Button>
        </div>
      </Specimen>
      <Specimen title={t('skeleton.title')} description={t('skeleton.description')}>
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <Skeleton className="size-12" rounded="full" />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-1/2" rounded="xs" />
              <Skeleton className="h-3 w-1/3" rounded="xs" />
            </div>
          </div>
          <SkeletonText lines={3} />
          <div>
            <SkeletonRow />
            <SkeletonRow />
          </div>
        </div>
      </Specimen>
      <Specimen title={t('empty.title')} description={t('empty.description')}>
        <EmptyState
          compact
          illustration="people"
          title={t('empty.heading')}
          description={t('empty.body')}
          action={<Button variant="primary">{t('empty.action')}</Button>}
        />
      </Specimen>
    </SpecimenGrid>
  );
}
