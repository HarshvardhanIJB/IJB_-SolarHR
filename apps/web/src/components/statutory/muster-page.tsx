'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { saveLink, useDayLabel, useErrorText, useStatutoryAccess } from './hooks';
import { MusterSheet, type MusterView } from './muster-table';
import { ComplianceNav } from './section-nav';
import { useMusterChoice } from './muster-choice';
import { useFocusReturn } from '../attendance/hooks';

/** The company's monthly muster for an attendance cycle: preview, free values and files. */
export function MusterPage() {
  const t = useTranslations('statutory.muster');
  const access = useStatutoryAccess();
  const errorText = useErrorText();
  const choice = useMusterChoice();
  const layouts = trpc.muster.layouts.useQuery(undefined, { retry: false });
  const [picked, setPicked] = useState('');
  const current = (layouts.data ?? []).filter((l) => l.current);
  const layout = current.find((l) => l.key === picked) ?? current[0];
  const ready = Boolean(choice.entityId && choice.periodId && layout);
  const preview = trpc.muster.preview.useQuery(
    {
      legalEntityId: choice.entityId,
      periodId: choice.periodId,
      layoutKey: layout?.key ?? '',
    },
    { enabled: ready, retry: false },
  );
  const [row, setRow] = useState<number | null>(null);
  const utils = trpc.useUtils();
  const request = trpc.muster.request.useMutation({
    onSuccess: (file) => {
      toast({ title: file.status === 'queued' ? t('queued') : t('made'), tone: 'positive' });
      void utils.muster.files.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const failed = [layouts, choice.entities, choice.periods].find((q) => q.isError);
  const notes = layout?.definition.columns.filter((c) => c.source === 'note') ?? [];
  const make = (format: 'xlsx' | 'pdf') =>
    layout &&
    request.mutate({
      legalEntityId: choice.entityId,
      periodId: choice.periodId,
      layoutKey: layout.key,
      format,
    });
  return (
    <Page width="full">
      <PageHeader title={t('title')} subtitle={t('subtitle')} tabs={<ComplianceNav inHeader />} />
      {failed && <LoadError query={failed} title={errorText(failed.error)} />}
      {layouts.data && current.length === 0 && (
        <EmptyState
          illustration="documents"
          title={t('noLayoutTitle')}
          description={t('noLayoutText')}
        />
      )}
      {access.musterLayout && (
        <p className="mb-4">
          <Link
            href="/staff/compliance/muster/design"
            className="text-callout text-accent-ink underline-offset-2 hover:underline"
          >
            {t('design')}
          </Link>
        </p>
      )}
      {layout && (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-end gap-4">
            {choice.fields}
            {current.length > 1 && (
              <Field label={t('layout')}>
                <Select
                  aria-label={t('layout')}
                  value={layout.key}
                  onValueChange={setPicked}
                  options={current.map((l) => ({ value: l.key, label: l.name }))}
                />
              </Field>
            )}
            <Button
              leading={<FileSpreadsheet />}
              disabled={!ready}
              loading={request.isPending && request.variables?.format === 'xlsx'}
              onClick={() => make('xlsx')}
              data-testid="muster-xlsx"
            >
              {t('excel')}
            </Button>
            <Button
              leading={<FileText />}
              disabled={!ready}
              loading={request.isPending && request.variables?.format === 'pdf'}
              onClick={() => make('pdf')}
              data-testid="muster-pdf"
            >
              {t('pdf')}
            </Button>
          </div>
          {preview.isLoading && ready && <Skeleton className="h-64" rounded="card" />}
          {preview.isError && <LoadError query={preview} title={errorText(preview.error)} />}
          {preview.data && (
            <>
              {preview.data.document.provisional && (
                <Banner tone="warning" title={preview.data.document.provisional}>
                  {t('provisionalText')}
                </Banner>
              )}
              {preview.data.unknownCodes.length > 0 && (
                <Banner tone="warning" title={t('unknownCodesTitle')}>
                  {t('unknownCodes', { codes: preview.data.unknownCodes.join(', ') })}
                </Banner>
              )}
              <MusterSheet
                view={preview.data}
                {...(access.musterNote && notes.length > 0 ? { onRow: setRow } : {})}
              />
            </>
          )}
          <Files entityId={choice.entityId} />
        </div>
      )}
      {row !== null && preview.data && (
        <NoteSheet
          view={preview.data}
          index={row}
          notes={notes.map((c) => ({ field: c.field ?? '', heading: c.heading }))}
          columns={layout?.definition.columns ?? []}
          entityId={choice.entityId}
          periodId={choice.periodId}
          onClose={() => setRow(null)}
        />
      )}
    </Page>
  );
}

function NoteSheet({
  view,
  index,
  notes,
  columns,
  entityId,
  periodId,
  onClose,
}: {
  view: MusterView;
  index: number;
  notes: { field: string; heading: string }[];
  columns: { source: string; field?: string | undefined }[];
  entityId: string;
  periodId: string;
  onClose: () => void;
}) {
  const t = useTranslations('statutory.muster');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const returnFocus = useFocusReturn();
  const close = () => {
    onClose();
    returnFocus();
  };
  const save = trpc.muster.saveNote.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  // Where each free value sits in the row: the date columns take one heading per day.
  const dayCount = view.document.kinds.filter((k) => k === 'day').length;
  const valueOf = (field: string): string => {
    let at = 0;
    for (const column of columns) {
      if (column.source === 'note' && column.field === field)
        return String(view.document.rows[index]?.[at] ?? '');
      at += column.source === 'days' ? dayCount : 1;
    }
    return '';
  };
  const [edits, setEdits] = useState<Record<string, string>>({});
  const nameAt = columns.findIndex((c) => c.source === 'name');
  const title = nameAt >= 0 ? String(view.document.rows[index]?.[nameAt] ?? '') : t('valuesTitle');
  return (
    <Sheet open onOpenChange={(open) => !open && close()}>
      <SheetContent
        title={title}
        description={t('valuesText')}
        footer={
          <>
            <Button onClick={close}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={Object.keys(edits).length === 0}
              onClick={async () => {
                for (const [field, value] of Object.entries(edits))
                  await save.mutateAsync({
                    legalEntityId: entityId,
                    periodId,
                    personId: view.personIds[index]!,
                    field,
                    value,
                  });
                toast({ title: t('valuesSaved'), tone: 'positive' });
                await utils.muster.preview.invalidate();
                close();
              }}
              data-testid="save-values"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {notes.map((note) => (
            <Field key={note.field} label={note.heading}>
              <Input
                value={edits[note.field] ?? valueOf(note.field)}
                maxLength={200}
                onChange={(e) => setEdits((v) => ({ ...v, [note.field]: e.target.value }))}
              />
            </Field>
          ))}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function Files({ entityId }: { entityId: string }) {
  const t = useTranslations('statutory.muster');
  const errorText = useErrorText();
  const day = useDayLabel();
  const list = trpc.muster.files.useQuery(
    { legalEntityId: entityId },
    {
      enabled: entityId !== '',
      retry: false,
      refetchInterval: (query) =>
        query.state.data?.files.some((f) => f.status === 'queued') ? 4000 : false,
    },
  );
  const download = trpc.muster.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <section aria-labelledby="muster-files" className="flex flex-col gap-3">
      <h2 id="muster-files" className="text-title-2">
        {t('files')}
      </h2>
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {list.data && list.data.files.length === 0 && list.data.withheld === 0 && (
        <p className="text-callout text-text-2">{t('noFiles')}</p>
      )}
      {list.data && list.data.withheld > 0 && (
        <p className="text-callout text-text-2" data-testid="muster-withheld">
          {t('withheld', { count: list.data.withheld })}
        </p>
      )}
      <ul className="flex flex-col gap-3" data-testid="muster-files">
        {(list.data?.files ?? []).map((f) => (
          <Card key={f.id} as="li" padding="md" data-testid="muster-file" data-status={f.status}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-headline">
                  {t('fileLine', {
                    from: day(f.from),
                    to: day(f.to),
                    format: f.format === 'xlsx' ? t('excel') : t('pdf'),
                  })}
                </p>
                <p className="text-callout text-text-2">
                  {t('fileMeta', { name: f.madeBy ?? '', date: day(f.madeOn), rows: f.rows })}
                </p>
              </div>
              {f.provisional && <Badge tone="warning">{t('provisionalBadge')}</Badge>}
              <Badge
                tone={
                  f.status === 'ready' ? 'positive' : f.status === 'failed' ? 'negative' : 'warning'
                }
              >
                {t(`fileStatus.${f.status}`)}
              </Badge>
              {f.status === 'ready' && (
                <Button
                  leading={<Download />}
                  loading={download.isPending && download.variables?.fileId === f.id}
                  onClick={() => download.mutate({ fileId: f.id })}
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
