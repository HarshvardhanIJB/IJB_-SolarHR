'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { RequestForm } from './request-form';
import { day, Row, useFail, useNs } from './shared';
import { LoadError } from '../load-error';

export const changeTone = {
  pending: 'warning',
  sent_back: 'warning',
  approved: 'positive',
  rejected: 'negative',
  withdrawn: 'neutral',
} as const;

/** What I asked HR to change, and what they said. */
export function MyChangesPage() {
  const today = useOrgToday();
  const t = useNs('records.mine');
  const ts = useNs('records.section');
  const tst = useNs('records.status');
  const fail = useFail();
  const utils = trpc.useUtils();
  const person = trpc.people.mine.useQuery();
  const query = trpc.records.changes.mine.useQuery(undefined, { retry: false });
  const withdraw = trpc.records.changes.withdraw.useMutation();
  const resubmit = trpc.records.changes.resubmit.useMutation();
  const [adding, setAdding] = useState(false);
  const personId = person.data?.personId;
  // The first load shows its loading state; a failed first load its error, never the empty state.
  if (query.isPending) return <PageSkeleton kind="record" label={t('title')} />;

  return (
    <Page width="reading">
      <PageHeader
        back={{ href: '/staff/me', label: t('back') }}
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          personId && (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => setAdding(true)}
              data-testid="new-change"
            >
              {t('new')}
            </Button>
          )
        }
      />
      {/* A refresh that failed leaves the requests on screen with the error above them. */}
      {query.isError && !query.isLoadingError && <LoadError query={query} />}
      {query.isLoadingError ? (
        <LoadError query={query} />
      ) : (query.data ?? []).length === 0 ? (
        <Card>
          <EmptyState
            illustration="documents"
            title={t('emptyTitle')}
            description={t('emptyBody')}
          />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.map((request) => (
              <Row
                key={request.id}
                testId="my-change"
                actions={
                  <>
                    <Badge tone={changeTone[request.status]}>{tst(request.status)}</Badge>
                    {request.status === 'sent_back' && (
                      <Button
                        size="sm"
                        variant="primary"
                        loading={resubmit.isPending}
                        onClick={() =>
                          resubmit.mutate(
                            { requestId: request.id },
                            {
                              onSuccess: () => {
                                toast({ title: t('sent'), tone: 'positive' });
                                void utils.records.invalidate();
                              },
                              onError: fail,
                            },
                          )
                        }
                      >
                        {t('resubmit')}
                      </Button>
                    )}
                    {(request.status === 'pending' || request.status === 'sent_back') && (
                      <Button
                        size="sm"
                        onClick={() =>
                          withdraw.mutate(
                            { requestId: request.id },
                            {
                              onSuccess: () => {
                                toast({ title: t('withdrawn') });
                                void utils.records.invalidate();
                              },
                              onError: fail,
                            },
                          )
                        }
                      >
                        {t('withdraw')}
                      </Button>
                    )}
                  </>
                }
              >
                <Link
                  href={`/staff/people/changes/${request.id}`}
                  className="rounded-control text-headline text-accent-ink hover:underline"
                >
                  {ts(request.section)}
                </Link>
                <p className="text-callout text-text-2">
                  {t('requested', { date: day(request.requestedOn) })}
                </p>
                {request.decisionComment && (
                  <p className="text-callout">
                    {t('hrSaid', { comment: request.decisionComment })}
                  </p>
                )}
              </Row>
            ))}
          </ul>
        </Card>
      )}
      {personId && (
        <RequestForm open={adding} onOpenChange={setAdding} personId={personId} today={today} />
      )}
    </Page>
  );
}
