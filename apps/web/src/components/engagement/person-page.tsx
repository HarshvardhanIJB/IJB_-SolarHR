'use client';

import { Card, EmptyState, Page, PageHeader, PageSkeleton } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { Feed } from './feed';
import { useErrorText } from './hooks';

/** What one colleague has received. */
export function PersonRecognitionPage({ personId }: { personId: string }) {
  const t = useTranslations('engagement.person');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const query = trpc.engagement.kudos.person.useQuery({ personId }, { retry: false });
  const back = { href: '/staff/recognition', label: t('back') };
  if (query.isLoadingError) {
    return (
      <Page width="reading">
        <PageHeader title={t('mine')} back={back} />
        <LoadError query={query} title={tc('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="record" label={tc('loading')} />;
  const { person, isMe, items } = query.data;
  return (
    <Page width="reading">
      <PageHeader
        title={isMe ? t('mine') : t('title', { name: person.name })}
        subtitle={person.title}
        back={back}
      />
      {query.isError && <LoadError query={query} title={tc('loadFailed')} />}
      {items.length === 0 ? (
        <EmptyState illustration="people" title={t('empty')} />
      ) : (
        <Card>
          <Feed items={items} />
        </Card>
      )}
    </Page>
  );
}
