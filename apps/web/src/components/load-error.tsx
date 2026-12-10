'use client';

import { Banner, Button } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

/**
 * A request that failed: what happened and a way to try again. A list shows this instead of its
 * empty state, so a failure never reads as "nothing here yet".
 */
export function LoadError({
  query,
  title,
  children,
}: {
  query: { refetch: () => unknown };
  /** What went wrong, when the screen has its own words for it. */
  title?: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations('app.loadError');
  return (
    <Banner
      tone="negative"
      title={title ?? t('title')}
      action={
        <Button size="sm" onClick={() => void query.refetch()}>
          {t('retry')}
        </Button>
      }
    >
      {children}
    </Banner>
  );
}
