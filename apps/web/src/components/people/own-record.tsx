'use client';

import { Button, Card, EmptyState, Page, PageSkeleton } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { PersonRecord } from './person-record';

/** /staff/me: the signed-in employee's own record, read-only here. */
export function OwnRecord() {
  const t = useTranslations('people.record');
  const mine = trpc.people.mine.useQuery(undefined, { retry: false });
  if (mine.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (!mine.data?.personId) {
    return (
      <Page>
        <Card>
          <EmptyState
            illustration="inbox"
            title={t('noOwnTitle')}
            description={t('noOwnBody')}
            action={
              <Button asChild>
                <Link href="/staff">{t('backHome')}</Link>
              </Button>
            }
          />
        </Card>
      </Page>
    );
  }
  return <PersonRecord personId={mine.data.personId} own />;
}
