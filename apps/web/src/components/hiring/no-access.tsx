'use client';

import { Card, EmptyState } from '@solarhr/ui';
import { useTranslations } from 'next-intl';

export function NoAccess() {
  const t = useTranslations('hiring.common');
  return (
    <Card>
      <EmptyState illustration="inbox" title={t('noAccessTitle')} description={t('noAccessBody')} />
    </Card>
  );
}
