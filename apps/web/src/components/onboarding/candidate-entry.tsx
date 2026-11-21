'use client';

import { Button, Card } from '@solarhr/ui';
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { ONBOARDING_PATHS, useT } from './hooks';

/**
 * A card that leads a candidate with joining formalities to them: on the portal home and under an accepted
 * offer. It shows nothing for someone who has no case (the server says "none"), so it is safe to place anywhere.
 */
export function OnboardingEntry({ compact = false }: { compact?: boolean }) {
  const t = useT('entry');
  const query = trpc.onboarding.candidate.case.useQuery(undefined, { retry: false });
  const view = query.data;
  if (!view) return null;
  const verified = view.status === 'verified';
  return (
    <Card className="flex flex-col gap-3" data-testid="onboarding-entry">
      <div>
        <h2 className={compact ? 'text-headline' : 'text-title-3'}>
          {verified ? t('doneTitle') : t('title')}
        </h2>
        <p className="mt-1 text-callout text-text-2">
          {verified
            ? t('doneBody')
            : t('body', { done: view.progress.done, total: view.progress.total })}
        </p>
      </div>
      <Button
        asChild
        variant={verified ? 'secondary' : 'primary'}
        trailing={<ArrowRight aria-hidden="true" />}
        className="self-start"
      >
        <Link href={ONBOARDING_PATHS.candidate} data-testid="entry-link">
          {verified ? t('open') : t('go')}
        </Link>
      </Button>
    </Card>
  );
}
