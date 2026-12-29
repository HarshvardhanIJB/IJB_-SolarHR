'use client';

import { EmptyState, Page, PageHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

export function NoAccess() {
  const t = useTranslations('compensation.common');
  return (
    <Page>
      <PageHeader title={t('title')} />
      <EmptyState illustration="inbox" title={t('noAccessTitle')} description={t('noAccessBody')} />
    </Page>
  );
}
