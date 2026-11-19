'use client';

import {
  Button,
  EmptyState,
  FirstRun,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
  type IllustrationName,
} from '@solarhr/ui';
import { Upload } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

export function EmptyPattern() {
  const t = useTranslations('showcase.pat.empty');
  const [kind, setKind] = useState<'collection' | 'record' | 'dashboard' | 'board'>('collection');
  const illos: IllustrationName[] = [
    'people',
    'inbox',
    'search',
    'calendar',
    'documents',
    'chart',
    'org',
    'done',
  ];
  return (
    <div>
      <Page>
        <PageHeader title={t('title')} subtitle={t('subtitle')} />
        <FirstRun
          illustration="org"
          title={t('firstTitle')}
          description={t('firstBody')}
          action={
            <Button variant="primary" leading={<Upload />}>
              {t('firstAction')}
            </Button>
          }
        />
        <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {illos.map((i) => (
            <div key={i} className="rounded-card border border-border bg-surface shadow-card">
              <EmptyState compact illustration={i} title={t(`illo.${i}`)} />
            </div>
          ))}
        </div>
        <div className="mt-12 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-title-2">{t('loading')}</h2>
          <SegmentedControl
            aria-label={t('loading')}
            size="sm"
            value={kind}
            onValueChange={setKind}
            options={(['collection', 'record', 'dashboard', 'board'] as const).map((k) => ({
              value: k,
              label: t(`kinds.${k}`),
            }))}
          />
        </div>
      </Page>
      <div className="pointer-events-none -mt-6 opacity-100">
        <PageSkeleton kind={kind} label={t('loadingLabel')} />
      </div>
    </div>
  );
}
