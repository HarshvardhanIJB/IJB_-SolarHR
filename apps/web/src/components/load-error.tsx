'use client';

import { Banner, Button } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { loadErrorKind } from '../lib/load-error-kind';

/**
 * A request that failed: what happened and a way to try again. A list shows this instead of its
 * empty state, so a failure never reads as "nothing here yet".
 *
 * Without a `title` of the screen's own, the words come from the tRPC error code of the query:
 * "You don't have access to this" (no retry: asking again cannot help), "Your sign-in has ended",
 * or "This could not be loaded" for a failure.
 */
export function LoadError({
  query,
  title,
  children,
}: {
  query: { refetch: () => unknown; error?: unknown };
  /** What went wrong, when the screen has its own words for it. */
  title?: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations('app.loadError');
  const kind = title === undefined ? loadErrorKind(query.error) : 'failed';
  const retry = kind === 'failed';
  return (
    <Banner
      tone="negative"
      title={
        title ??
        (kind === 'noAccess'
          ? t('noAccessTitle')
          : kind === 'signedOut'
            ? t('signedOutTitle')
            : t('title'))
      }
      action={
        retry ? (
          <Button size="sm" onClick={() => void query.refetch()}>
            {t('retry')}
          </Button>
        ) : undefined
      }
    >
      {children ??
        (kind === 'noAccess'
          ? t('noAccessBody')
          : kind === 'signedOut'
            ? t('signedOutBody')
            : null)}
    </Banner>
  );
}
