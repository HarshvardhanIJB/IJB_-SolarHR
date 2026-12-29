'use client';

import { Badge, Button, Card, EmptyState, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ReasonDialog } from '../joining/reason-dialog';
import { day, openLink, Row, useErrorText, useFail, useNs } from '../records/shared';
import { AssetsNav } from './nav';
import { LoadError } from '../load-error';

function Photos({ reportId }: { reportId: string }) {
  const t = useNs('assets.reports');
  const fail = useFail();
  const photos = trpc.assets.reports.photos.useQuery({ reportId }, { retry: false });
  const open = trpc.assets.reports.photo.useMutation();
  return (
    <>
      {(photos.data ?? []).map((photo, index) => (
        <Button
          key={photo.id}
          size="sm"
          onClick={() =>
            open.mutate({ reportId, documentId: photo.id }, { onSuccess: openLink, onError: fail })
          }
        >
          {t('photo', { n: index + 1 })}
        </Button>
      ))}
    </>
  );
}

export function ReportsPage() {
  const t = useNs('assets.reports');
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const query = trpc.assets.reports.list.useQuery(undefined, { retry: false });
  const options = trpc.assets.options.useQuery(undefined, { retry: false });
  const close = trpc.assets.reports.close.useMutation();
  const [closing, setClosing] = useState<string | null>(null);

  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<AssetsNav inHeader />} />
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
            {query.data!.map((report) => (
              <Row
                key={report.id}
                testId="report"
                actions={
                  <>
                    <Photos reportId={report.id} />
                    {report.assetId && (
                      <Button asChild size="sm">
                        <Link href={`/staff/assets/${report.assetId}`}>{t('openAsset')}</Link>
                      </Button>
                    )}
                    {report.status === 'open' && options.data?.can.manage ? (
                      <Button size="sm" onClick={() => setClosing(report.id)}>
                        {t('close')}
                      </Button>
                    ) : (
                      report.status === 'closed' && <Badge tone="neutral">{t('closed')}</Badge>
                    )}
                  </>
                }
              >
                <p className="flex flex-wrap items-center gap-2 text-body">
                  {report.personName}
                  <Badge tone={report.kind === 'lost' ? 'negative' : 'warning'}>
                    {t(`kind.${report.kind}`)}
                  </Badge>
                </p>
                <p className="text-callout text-text-2">
                  {report.item} · {t('on', { date: day(report.occurredOn) })}
                </p>
                <p className="mt-1 text-callout">{report.description}</p>
                {report.resolution && (
                  <p className="mt-1 text-callout text-text-2">{report.resolution}</p>
                )}
              </Row>
            ))}
          </ul>
        </Card>
      )}
      <ReasonDialog
        open={closing !== null}
        onOpenChange={(o) => !o && setClosing(null)}
        title={t('closeTitle')}
        label={t('resolution')}
        confirm={t('close')}
        loading={close.isPending}
        onConfirm={(resolution) =>
          closing &&
          close.mutate(
            { reportId: closing, resolution },
            {
              onSuccess: () => {
                setClosing(null);
                toast({ title: t('closed'), tone: 'positive' });
                void utils.assets.invalidate();
              },
              onError: fail,
            },
          )
        }
      />
    </Page>
  );
}
