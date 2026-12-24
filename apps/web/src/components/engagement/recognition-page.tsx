'use client';

import { Button, Card, EmptyState, Page, PageHeader, PageSkeleton } from '@solarhr/ui';
import { Heart, Trophy } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { Feed } from './feed';
import { GiveKudosDialog } from './give-kudos';
import { useAccess, useErrorText } from './hooks';

export function RecognitionPage() {
  const access = useAccess();
  const t = useTranslations('engagement.recognition');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const feed = trpc.engagement.kudos.feed.useQuery(undefined, { retry: false });
  const [giving, setGiving] = useState(false);
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            <Button asChild variant="secondary" leading={<Trophy aria-hidden="true" />}>
              <Link href="/staff/recognition/awards">{t('awards')}</Link>
            </Button>
            {access?.canGive && (
              <Button
                variant="primary"
                leading={<Heart aria-hidden="true" />}
                onClick={() => setGiving(true)}
              >
                {t('give')}
              </Button>
            )}
          </>
        }
      />
      {feed.isError && (
        <div className="mb-4">
          <LoadError query={feed} title={tc('loadFailed')}>
            {errorText(feed.error)}
          </LoadError>
        </div>
      )}
      {!feed.data ? (
        feed.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : feed.data.length === 0 ? (
        <EmptyState illustration="people" title={t('empty')} description={t('emptyBody')} />
      ) : (
        <Card>
          <Feed items={feed.data} canHide={access?.canModerate ?? false} />
        </Card>
      )}
      <GiveKudosDialog open={giving} onClose={() => setGiving(false)} />
    </Page>
  );
}
