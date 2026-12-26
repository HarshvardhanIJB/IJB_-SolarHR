'use client';

import { Button } from '@solarhr/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition } from 'react';
import { ProblemScreen } from './problem-screen';

/**
 * What a route's error boundary shows. The error itself is never shown: only plain words, a retry
 * that asks the server again, and a way back to the start.
 */
export function RouteError({ reset }: { reset: () => void }) {
  const t = useTranslations('app.problem');
  const router = useRouter();
  return (
    <ProblemScreen
      title={t('errorTitle')}
      body={t('errorBody')}
      actions={
        <>
          <Button
            variant="primary"
            onClick={() =>
              startTransition(() => {
                router.refresh();
                reset();
              })
            }
          >
            {t('retry')}
          </Button>
          <Button asChild>
            <Link href="/">{t('backToStart')}</Link>
          </Button>
        </>
      }
    />
  );
}
