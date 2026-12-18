'use client';

import { Badge, Button, toast } from '@solarhr/ui';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { useNs } from '../records/shared';
import { day, stageTone, useExitFail } from './shared';

/**
 * The exit on a person's job tab, from the exit case: kind, stage and last day with a link for
 * those who may read exits; "Leaving on" and the date for anyone else who may see the person. With
 * no case, a date typed before cases existed shows as it is, and someone who manages employment
 * can clear it.
 */
export function ExitSummary({
  personId,
  fallback = null,
  typedExit = false,
}: {
  personId: string;
  fallback?: ReactNode;
  /** The job facts hold a typed exit date. */
  typedExit?: boolean;
}) {
  const t = useNs('offboarding.summary');
  const tr = useNs('offboarding.reason');
  const ts = useNs('offboarding.stage');
  const { can } = useCan();
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const query = trpc.offboarding.forPerson.useQuery({ personId }, { retry: false });
  const clear = trpc.offboarding.clearTypedExit.useMutation();
  const [asking, setAsking] = useState(false);
  const exit = query.data;
  // A failed first load is not "no exit"; a refresh that fails keeps what is on screen, with the error above it.
  if (query.isLoadingError) return <LoadError query={query} />;
  const failed = query.isError ? <LoadError query={query} /> : null;
  if (!exit)
    return (
      <div className="flex flex-wrap items-center gap-2">
        {failed}
        {fallback}
        {query.isSuccess && typedExit && can('people.employment.manage') && (
          <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
            {t('clearTyped')}
          </Button>
        )}
        <ReasonDialog
          open={asking}
          onOpenChange={setAsking}
          title={t('clearTyped')}
          description={t('clearTypedBody')}
          label={t('reason')}
          confirm={t('clearTyped')}
          loading={clear.isPending}
          onConfirm={(reason) =>
            clear.mutate(
              { personId, reason },
              {
                onSuccess: () => {
                  setAsking(false);
                  toast({ title: t('cleared'), tone: 'positive' });
                  void utils.people.invalidate();
                },
                onError: fail,
              },
            )
          }
        />
      </div>
    );
  if (exit.visibility === 'date_only')
    return (
      <>
        {failed}
        <p className="text-body" data-testid="exit-summary">
          {t('leavingOn', { date: day(exit.lastDay) })}
        </p>
      </>
    );
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="exit-summary">
      {failed}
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
