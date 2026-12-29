'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import {
  addMonths,
  monthBounds,
  REGISTER_KINDS,
  type RegisterKind,
} from '@solarhr/module-statutory/client';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { saveLink, useDayLabel, useErrorText, useMonthLabel } from './hooks';
import { ComplianceNav } from './section-nav';

/** The statutory registers of a legal entity and month, as Excel (at once) and PDF (drawn by the worker). */
export function RegistersPage() {
  const t = useTranslations('statutory.registers');
  const tu = useTranslations('statutory.unverified');
  const errorText = useErrorText();
  const month = useMonthLabel();
  const entities = trpc.statutory.calendar.entities.useQuery(undefined, { retry: false });
  const today = trpc.statutory.calendar.today.useQuery(undefined, { retry: false });
  const [entity, setEntity] = useState('');
  const [picked, setPicked] = useState('');
  const failedQuery = [entities, today].find((q) => q.isError);
  const entityId = entity || entities.data?.[0]?.id || '';
  const thisMonth = today.data ? `${monthBounds(today.data).from}` : '';
  const monthId = picked || (thisMonth ? addMonths(thisMonth, -1) : '');
  const months = thisMonth ? Array.from({ length: 13 }, (_, i) => addMonths(thisMonth, -i)) : [];
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<ComplianceNav inHeader />} />
      <Banner tone="warning" title={tu('title')} className="mb-6">
        {tu('text')}
      </Banner>
      {(entities.isLoading || today.isLoading) && <Skeleton className="h-48" rounded="card" />}
      {failedQuery && <LoadError query={failedQuery} title={errorText(failedQuery.error)} />}
      {entities.data && entities.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {entities.data && entities.data.length > 0 && monthId && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap gap-4">
            {entities.data.length > 1 && (
              <Field label={t('entity')}>
                <Select
                  aria-label={t('entity')}
                  value={entityId}
                  onValueChange={setEntity}
                  options={entities.data.map((e) => ({ value: e.id, label: e.name }))}
                />
              </Field>
            )}
            <Field label={t('month')}>
              <Select
                aria-label={t('month')}
                value={monthId}
                onValueChange={setPicked}
                options={months.map((m) => ({ value: m, label: month(m) }))}
              />
            </Field>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            {REGISTER_KINDS.map((kind) => (
              <KindCard key={kind} kind={kind} entityId={entityId} month={monthId} />
            ))}
          </div>
          <MadeList entityId={entityId} month={monthId} />
        </div>
      )}
    </Page>
  );
}

function KindCard({
  kind,
  entityId,
  month,
}: {
  kind: RegisterKind;
  entityId: string;
  month: string;
}) {
  const t = useTranslations('statutory.registers');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const request = trpc.statutory.registers.request.useMutation({
    onSuccess: (file) => {
      toast({ title: file.status === 'queued' ? t('queued') : t('requested'), tone: 'positive' });
      void utils.statutory.registers.list.invalidate();
    },
    onError: (error) =>
      toast({
        title: errorText(error),
        tone: 'negative',
      }),
  });
  return (
    <Card padding="md" data-testid={`register-${kind}`}>
      <h2 className="text-headline">{t(`kinds.${kind}`)}</h2>
      <p className="mt-1 text-callout text-text-2">{t(`kindText.${kind}`)}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          leading={<FileSpreadsheet />}
          loading={request.isPending && request.variables?.format === 'xlsx'}
          onClick={() => request.mutate({ legalEntityId: entityId, month, kind, format: 'xlsx' })}
          data-testid={`request-${kind}-xlsx`}
        >
          {t('excel')}
        </Button>
        <Button
          leading={<FileText />}
          loading={request.isPending && request.variables?.format === 'pdf'}
          onClick={() => request.mutate({ legalEntityId: entityId, month, kind, format: 'pdf' })}
          data-testid={`request-${kind}-pdf`}
        >
          {t('pdf')}
        </Button>
      </div>
    </Card>
  );
}

function MadeList({ entityId, month }: { entityId: string; month: string }) {
  const t = useTranslations('statutory.registers');
  const errorText = useErrorText();
  const day = useDayLabel();
  const list = trpc.statutory.registers.list.useQuery(
    { legalEntityId: entityId, month },
    {
      retry: false,
      refetchInterval: (query) =>
        query.state.data?.some((f) => f.status === 'queued') ? 4000 : false,
    },
  );
  const download = trpc.statutory.registers.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <section aria-labelledby="registers-made" className="flex flex-col gap-3">
      <h2 id="registers-made" className="text-title-2">
        {t('made')}
      </h2>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.length === 0 && (
        <p className="text-callout text-text-2">{t('noFiles')}</p>
      )}
      <ul className="flex flex-col gap-3" data-testid="register-files">
        {(list.data ?? []).map((f) => (
          <Card key={f.id} as="li" padding="md" data-testid="register-file" data-status={f.status}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-headline">
                  {t('fileLine', {
                    kind: t(`kinds.${f.kind}`),
                    format: f.format === 'xlsx' ? t('excel') : t('pdf'),
                  })}
                </p>
                <p className="text-callout text-text-2">
                  {t('fileMeta', { name: f.madeBy ?? '', date: day(f.madeOn) })}
                </p>
              </div>
              <Badge
                tone={
                  f.status === 'ready' ? 'positive' : f.status === 'failed' ? 'negative' : 'warning'
                }
              >
                {f.status === 'ready'
                  ? t('ready')
                  : f.status === 'failed'
                    ? t('failed')
                    : t('queuedStatus')}
              </Badge>
              {f.status === 'ready' && (
                <Button
                  leading={<Download />}
                  loading={download.isPending && download.variables?.fileId === f.id}
                  onClick={() => download.mutate({ fileId: f.id })}
                  data-testid="download-register"
                >
                  {t('download')}
                </Button>
              )}
            </div>
          </Card>
        ))}
      </ul>
    </section>
  );
}
