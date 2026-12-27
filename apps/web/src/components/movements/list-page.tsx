'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  SegmentedControl,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { useCan } from '../org/hooks';
import { day, Row, useErrorText, useFail, useNs } from '../records/shared';
import { moveTone } from './shared';
import { LoadError } from '../load-error';
import { useUrlParam } from '../org/url-params';

export function MovesPage() {
  const t = useNs('movements.list');
  const tk = useNs('movements.kind');
  const ts = useNs('movements.status');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const { can } = useCan();
  const [view, setView] = useUrlParam<'open' | 'all'>('view', 'all', ['open', 'all']);
  const query = trpc.movements.list.useQuery({ open: view === 'open' }, { retry: false });
  const markers = trpc.movements.payRevisions.pending.useQuery(undefined, {
    enabled: can('movements.pay_marker.read'),
    retry: false,
  });
  const handled = trpc.movements.payRevisions.handled.useMutation();
  const [handling, setHandling] = useState<string | null>(null);

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          query.data?.canPropose && (
            <Button asChild variant="primary" leading={<Plus aria-hidden="true" />}>
              <Link href="/staff/people/moves/new">{t('propose')}</Link>
            </Button>
          )
        }
      />
      <div className="mb-4">
        <SegmentedControl
          aria-label={t('title')}
          value={view}
          onValueChange={setView}
          options={[
            { value: 'all', label: t('all') },
            { value: 'open', label: t('openOnly') },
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
      ) : query.isLoadingError ? null : query.data!.rows.length === 0 ? (
        <Card>
          <EmptyState illustration="org" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <Card>
          <ul>
            {query.data!.rows.map((move) => (
              <Row
                key={move.id}
                testId="move"
                actions={<Badge tone={moveTone[move.status]}>{ts(move.status)}</Badge>}
              >
                <Link
                  href={`/staff/people/moves/${move.id}`}
                  className="rounded-control text-headline text-accent-ink hover:underline"
                >
                  {move.personName}
                </Link>
                <p className="text-callout text-text-2">
                  {tk(move.kind)} · {t('from', { date: day(move.effectiveOn) })}
                </p>
                <p className="text-callout">
                  {move.before.title} ({move.before.grade}) → {move.after.title} ({move.after.grade}
                  )
                </p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      {markers.isError && (
        <div className="mt-6">
          <LoadError query={markers} title={errorText(markers.error)} />
        </div>
      )}
      {(markers.data ?? []).length > 0 && (
        <Card className="mt-6">
          <CardHeader title={t('markers')} />
          <ul>
            {markers.data!.map((marker) => (
              <Row
                key={marker.id}
                actions={
                  can('movements.pay_marker.manage') && (
                    <Button size="sm" onClick={() => setHandling(marker.id)}>
                      {t('handled')}
                    </Button>
                  )
                }
              >
                <p className="text-body">{marker.personName}</p>
                <p className="text-callout text-text-2">
                  {tk(marker.kind)} · {t('from', { date: day(marker.effectiveOn) })}
                </p>
              </Row>
            ))}
          </ul>
        </Card>
      )}
      <ReasonDialog
        open={handling !== null}
        onOpenChange={(o) => !o && setHandling(null)}
        title={t('handledTitle')}
        label={t('reference')}
        confirm={t('handled')}
        minLength={2}
        loading={handled.isPending}
        onConfirm={(reference) =>
          handling &&
          handled.mutate(
            { markerId: handling, reference },
            {
              onSuccess: () => {
                setHandling(null);
                toast({ title: t('handledToast'), tone: 'positive' });
                void utils.movements.invalidate();
              },
              onError: fail,
            },
          )
        }
      />
    </Page>
  );
}
