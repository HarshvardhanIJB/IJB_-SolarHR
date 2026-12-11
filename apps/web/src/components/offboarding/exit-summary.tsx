'use client';

import { Badge } from '@solarhr/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { useNs } from '../records/shared';
import { day, stageTone } from './shared';

/**
 * The exit on a person's job tab, from the exit case: kind, stage and last day with a link for
 * those who may read exits; "Leaving on" and the date for anyone else who may see the person.
 */
export function ExitSummary({
  personId,
  fallback = null,
}: {
  personId: string;
  fallback?: ReactNode;
}) {
  const t = useNs('offboarding.summary');
  const tr = useNs('offboarding.reason');
  const ts = useNs('offboarding.stage');
  const query = trpc.offboarding.forPerson.useQuery({ personId }, { retry: false });
  const exit = query.data;
  if (!exit) return <>{fallback}</>;
  if (exit.visibility === 'date_only')
    return (
      <p className="text-body" data-testid="exit-summary">
        {t('leavingOn', { date: day(exit.lastDay) })}
      </p>
    );
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="exit-summary">
      {exit.reason && <Badge tone="neutral">{tr(exit.reason)}</Badge>}
      <Badge tone={stageTone[exit.stage as keyof typeof stageTone]}>{ts(exit.stage)}</Badge>
      <span className="text-body">{t('lastDay', { date: day(exit.lastDay) })}</span>
      {exit.caseId && (
        <Link
          href={`/staff/people/exits/${exit.caseId}`}
          className="rounded-control text-callout text-accent-ink hover:underline"
        >
          {t('open')}
        </Link>
      )}
    </div>
  );
}
