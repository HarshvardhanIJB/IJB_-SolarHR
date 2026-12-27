'use client';

import { Button, Card, EmptyState, Page, PageHeader, Skeleton } from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { ChangeCard } from './pending-changes';
import { NoAccess, forbidden, useCompanyErrorText } from './shared';

const SCREENS = {
  entity: '/staff/settings/company',
  location: '/staff/settings/locations',
  workflow_limit: '/staff/settings/approval-limits',
  setting: '/staff/settings/overtime',
  document_type: '/staff/settings/document-types',
} as const;

/**
 * Where an approval in the inbox opens for a company set-up change of any kind: the change itself,
 * what it changes before and after, and the decision. The person who proposed it sees why they
 * cannot decide it.
 */
export function ChangeLanding({ id }: { id: string }) {
  const t = useTranslations('company.pending');
  const tn = useTranslations('company.nav');
  const tc = useTranslations('company.common');
  const errorText = useCompanyErrorText();
  const utils = trpc.useUtils();
  const change = trpc.company.changes.get.useQuery({ id }, { retry: false });

  if (change.isLoading)
    return (
      <Page>
        <Skeleton className="h-40" />
      </Page>
    );
  if (!change.data) {
    return (
      <Page>
        {forbidden(change.error) ? (
          <NoAccess />
        ) : (
          <LoadError query={change} title={tc('loadFailed')}>
            {errorText(change.error)}
          </LoadError>
        )}
      </Page>
    );
  }
  const data = change.data;
  const screen = SCREENS[data.subject];
  return (
    <Page>
      <PageHeader
        title={t('landingTitle')}
        back={{ href: screen, label: tc('back') }}
        subtitle={tn(
          data.subject === 'entity'
            ? 'entities'
            : data.subject === 'location'
              ? 'locations'
              : data.subject === 'document_type'
                ? 'documentTypes'
                : data.subject === 'setting'
                  ? 'overtime'
                  : 'limits',
        )}
      />
      {data.status === 'pending' ? (
        <ChangeCard change={data} onDecided={() => void utils.company.invalidate()} />
      ) : (
        <Card>
          <EmptyState
            illustration="done"
            title={t('decidedTitle')}
            description={t(`decided.${data.status}` as never)}
            action={
              <Button asChild>
                <Link href={screen}>{tc('back')}</Link>
              </Button>
            }
          />
        </Card>
      )}
    </Page>
  );
}
