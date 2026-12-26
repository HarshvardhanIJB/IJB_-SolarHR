'use client';

import { Badge, Button, Card, EmptyState, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { SHORT_REASON_MIN } from '../org/reason-dialog';
import { LoadError } from '../load-error';
import { Row, useNs } from '../records/shared';
import { day, itemTone, useExitError, useExitFail } from './shared';

/** Clearance items waiting on the signed-in person's department, then those already signed. */
export function ClearanceQueuePage() {
  const t = useNs('offboarding.queue');
  const ti = useNs('offboarding.item');
  const errorText = useExitError();
  const fail = useExitFail();
  const utils = trpc.useUtils();
  const query = trpc.offboarding.clearance.queue.useQuery(undefined, { retry: false });
  const signOff = trpc.offboarding.clearance.signOff.useMutation();
  const [refusing, setRefusing] = useState<string | null>(null);
  const done = () => {
    toast({ title: t('saved'), tone: 'positive' });
    void utils.offboarding.invalidate();
    void utils.home.invalidate();
  };
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {query.isError && <LoadError query={query} title={errorText(query.error)} />}
      {query.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.length === 0 ? (
        <Card>
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.map((row) => (
              <Row
                key={row.itemId}
                testId="queue-item"
                actions={
                  <>
                    <Badge tone={itemTone[row.status]}>{ti(row.status)}</Badge>
                    {row.status !== 'cleared' && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={signOff.isPending && signOff.variables?.itemId === row.itemId}
                        onClick={() =>
                          signOff.mutate(
                            { itemId: row.itemId, status: 'cleared' },
                            { onSuccess: done, onError: fail },
                          )
                        }
                        aria-label={t('clearFor', { name: row.personName, item: row.department })}
                      >
                        {t('clear')}
                      </Button>
                    )}
                    {row.status === 'pending' && (
                      <Button
                        size="sm"
                        onClick={() => setRefusing(row.itemId)}
                        aria-label={t('notClearFor', {
                          name: row.personName,
                          item: row.department,
                        })}
                      >
                        {t('notClear')}
                      </Button>
                    )}
                  </>
                }
              >
                <Link
                  href={`/staff/people/exits/${row.caseId}`}
                  className="rounded-control text-headline text-accent-ink hover:underline"
                >
                  {row.personName}
                </Link>
                <p className="text-callout text-text-2">
                  {row.department}: {row.label}
                </p>
                {row.lastDay && (
                  <p className="text-callout">{t('leaving', { date: day(row.lastDay) })}</p>
                )}
              </Row>
            ))}
          </ul>
        </Card>
      )}
      <ReasonDialog
        open={refusing !== null}
        onOpenChange={(o) => !o && setRefusing(null)}
        title={t('notClearTitle')}
        label={t('note')}
        confirm={t('notClear')}
        minLength={SHORT_REASON_MIN}
        loading={signOff.isPending}
        onConfirm={(note) =>
          refusing &&
          signOff.mutate(
            { itemId: refusing, status: 'not_cleared', note },
            { onSuccess: () => (setRefusing(null), done()), onError: fail },
          )
        }
      />
    </Page>
  );
}
