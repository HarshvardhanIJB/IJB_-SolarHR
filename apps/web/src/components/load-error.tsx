'use client';

import { Banner, Button } from '@solarhr/ui';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { loadErrorKind, loadErrorView } from '../lib/load-error-kind';
import { signInUrl } from '../lib/route-access';

/**
 * A request that failed: what happened and a way on. A list shows this instead of its empty state,
 * so a failure never reads as "nothing here yet".
 *
 * A screen may give its own words for a failure (`title`, `children`). The tRPC error code decides
 * when those would be wrong: no access ("You don't have access to this", with no retry) and a
 * sign-in that has ended (with the way to sign in).
 */
export function LoadError({
  query,
  title,
  children,
}: {
  query: { refetch: () => unknown; error?: unknown };
  /** What went wrong, when the screen has its own words for it. */
  title?: ReactNode;
  /** More about a failure, in the screen's words. */
  children?: ReactNode;
}) {
  const t = useTranslations('app.loadError');
  const pathname = usePathname();
  const kind = loadErrorKind(query.error);
  const view = loadErrorView(kind, title !== undefined);
  const code = view.words === 'code';
  return (
    <Banner
      tone="negative"
      title={
        code ? t(kind === 'signedOut' ? 'signedOutTitle' : 'noAccessTitle') : (title ?? t('title'))
      }
      action={
        view.action === 'signIn' ? (
          <Button size="sm" asChild>
            <Link href={signInUrl(pathname)}>{t('signIn')}</Link>
          </Button>
        ) : view.action === 'retry' ? (
          <Button size="sm" onClick={() => void query.refetch()}>
            {t('retry')}
          </Button>
        ) : undefined
      }
    >
      {code ? t(kind === 'signedOut' ? 'signedOutBody' : 'noAccessBody') : children}
    </Banner>
  );
}
