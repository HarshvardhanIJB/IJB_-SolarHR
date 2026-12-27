'use client';

import { PortalShell } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { RouteError } from '../components/route-error';

export default function ErrorPage({ reset }: { error: Error; reset: () => void }) {
  const t = useTranslations('app');
  return (
    <PortalShell orgName={t('name')}>
      <RouteError reset={reset} />
    </PortalShell>
  );
}
