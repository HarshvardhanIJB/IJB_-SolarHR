'use client';

import { useTranslations } from 'next-intl';
import { trpc } from '../trpc/client';

export function HealthStatus() {
  const t = useTranslations('app.health');
  const health = trpc.health.useQuery();

  let text = t('checking');
  if (health.isError) text = t('unavailable');
  else if (health.data) {
    const { version, db } = health.data;
    text = t('ok', { version, db: db.ok ? t('dbOk', { ms: db.latencyMs }) : t('dbDown') });
  }

  return (
    <p className="mt-4 text-body text-text-2" data-testid="health">
      {text}
    </p>
  );
}
