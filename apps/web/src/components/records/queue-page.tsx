'use client';

import {
  Badge,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
} from '@solarhr/ui';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { changeTone } from './my-changes-page';
import { day, Row, useErrorText, useNs } from './shared';
import { LoadError } from '../load-error';
import { useUrlParam } from '../org/url-params';

export function ChangeQueuePage() {
  const t = useNs('records.queue');
  const ts = useNs('records.section');
  const tst = useNs('records.status');
  const errorText = useErrorText();
  const [view, setView] = useUrlParam<'open' | 'all'>('view', 'open', ['open', 'all']);
  const query = trpc.records.changes.list.useQuery({ open: view === 'open' }, { retry: false });
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <div className="mb-4">
        <SegmentedControl
          aria-label={t('title')}
          value={view}
          onValueChange={setView}
          options={[
            { value: 'open', label: t('openOnly') },
            { value: 'all', label: t('all') },
          ]}
        />
      </div>
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {query.isLoading ? (
        <Skeleton className="h-48 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.length === 0 ? (
        <Card>
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.map((request) => (
              <Row
                key={request.id}
                testId="change-request"
                actions={
                  <>
                    <Badge tone={changeTone[request.status]}>{tst(request.status)}</Badge>
                    <Button asChild size="sm">
                      <Link href={`/staff/people/changes/${request.id}`}>{t('review')}</Link>
                    </Button>
                  </>
                }
              >
                <p className="text-headline">{request.personName}</p>
                <p className="text-callout text-text-2">
                  {ts(request.section)} · {t('effective', { date: day(request.effectiveFrom) })}
                </p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
