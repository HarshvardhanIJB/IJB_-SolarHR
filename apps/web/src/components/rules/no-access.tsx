'use client';

import { Card, EmptyState, Page, PageHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

export function NoAccess() {
  const t = useTranslations('rules.common');
  return (
    <Page>
      <PageHeader title={t('title')} />
      <Card>
        <EmptyState
          illustration="inbox"
          title={t('noAccessTitle')}
          description={t('noAccessBody')}
        />
      </Card>
    </Page>
  );
}
