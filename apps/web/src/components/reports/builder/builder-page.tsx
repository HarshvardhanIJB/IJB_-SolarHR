'use client';

import { isComplete, isPeriodComplete, type QueryDef } from '@solarhr/module-reports/client';
import {
  Banner,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  SkeletonTable,
  toast,
} from '@solarhr/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { builderMode } from './decide';
import { ExportButtons } from './export-buttons';
import { QueryEditor, readyQuery, startQuery } from './query-editor';
import { ResultTable } from './result-table';
import type { DatasetView, SavedView } from './types';

/**
 * Build a new report, change one of your own (`?id=`), or start a copy of one (`?id=&copy=1`). A
 * report that can no longer run as saved is only ever copied: saving over it would widen it.
 */
export function BuilderPage() {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const search = useSearchParams();
  const id = search.get('id');
  const asCopy = search.get('copy') !== null;
  const datasets = trpc.reports.builder.datasets.useQuery(undefined, { retry: false });
  const saved = trpc.reports.saved.get.useQuery(
    { id: id ?? '' },
    { retry: false, enabled: id !== null, refetchOnWindowFocus: false },
  );
  const loading = datasets.isLoading || (id !== null && saved.isLoading);
  const mode = builderMode(id === null ? undefined : saved.data, asCopy);
  const copying = mode === 'copy';
  return (
    <Page>
      <PageHeader
        title={t(id && !copying ? 'editTitle' : 'newTitle')}
        subtitle={t('builderHint')}
        back={{ href: '/staff/reports', label: t('back') }}
      />
      {loading && <Skeleton className="h-64" rounded="card" />}
      {datasets.isError && <LoadError query={datasets} title={errorText(datasets.error)} />}
      {saved.isError && <LoadError query={saved} title={errorText(saved.error)} />}
      {datasets.data && datasets.data.length === 0 && <p className="text-body">{t('noData')}</p>}
      {mode === 'blocked' && <Banner tone="warning" title={t('blockedShared')} />}
      {datasets.data &&
        datasets.data.length > 0 &&
        mode !== 'blocked' &&
        (id === null || saved.data) && (
          <Builder
            key={`${id ?? 'new'}-${copying}`}
            datasets={datasets.data}
            saved={id ? saved.data : undefined}
            copying={copying}
          />
        )}
    </Page>
  );
}

function Builder({
  datasets,
  saved,
  copying,
}: {
  datasets: DatasetView[];
  saved: SavedView | undefined;
  copying: boolean;
}) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  // Employees is what most reports are of; a saved report keeps its own.
  const first = datasets.find((d) => d.id === (saved?.datasetId ?? 'people')) ?? datasets[0]!;
  const [datasetId, setDatasetId] = useState(first.id);
  const dataset = datasets.find((d) => d.id === datasetId) ?? first;
  const [query, setQuery] = useState<QueryDef>(() => saved?.query ?? startQuery(first));
  const [name, setName] = useState(
    saved ? (copying ? t('copyOf', { name: saved.name }) : saved.name) : '',
  );
  const [confirming, setConfirming] = useState(false);
  // The report being changed; a copy is a new one.
  const target = copying ? undefined : saved;
  const removed = saved?.removed ?? [];
  const unfinished =
    query.filters.filter((f) => !isComplete(f)).length + (isPeriodComplete(query.period) ? 0 : 1);
  const preview = trpc.reports.builder.preview.useMutation();
  const [ran, setRan] = useState<{
    datasetId: string;
    query: QueryDef;
    /** Filters not finished, so not applied. */
    skipped: number;
  } | null>(null);

  const run = (of: string, what: QueryDef) => {
    const ready = readyQuery(what);
    setRan({ datasetId: of, query: ready, skipped: what.filters.length - ready.filters.length });
    // A filter just added has no value yet: ask for its column's choices all the same.
    preview.mutate({ datasetId: of, query: ready, choicesFor: what.filters.map((f) => f.field) });
  };
  // One look when the page opens, so the filter lists have their choices; after that, on asking.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    run(datasetId, query);
  });

  const done = (reportId: string) => {
    void utils.reports.saved.invalidate();
    toast({ title: t('saved'), tone: 'positive' });
    router.push(`/staff/reports/saved/${reportId}`);
  };
  const failed = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const create = trpc.reports.saved.create.useMutation({
    onSuccess: (out) => done(out.id),
    onError: failed,
  });
  const update = trpc.reports.saved.update.useMutation({
    onSuccess: () => done(target!.id),
    onError: failed,
  });
  const submit = () => {
    const body = { name: name.trim(), query };
    if (target) update.mutate({ id: target.id, ...body, confirmRemoved: removed });
    else create.mutate({ datasetId, ...body });
  };
  const data = preview.data;
  const current = data && ran?.datasetId === datasetId ? data : undefined;

  return (
    <div className="flex flex-col gap-4">
      {removed.length > 0 && (
        <Banner tone="warning" title={t(copying ? 'copyRemoved' : 'willRemove')}>
          <ul data-testid="removed-list">
            {removed.map((part) => (
              <li key={part}>{part}</li>
            ))}
          </ul>
        </Banner>
      )}
      <div className="max-w-[560px]">
        <Field label={t('dataset')} hint={dataset.note}>
          <Select
            aria-label={t('dataset')}
            className="w-72 max-w-full"
            value={datasetId}
            disabled={saved !== undefined}
            onValueChange={(next) => {
              const chosen = datasets.find((d) => d.id === next)!;
              const fresh = startQuery(chosen);
              setDatasetId(next);
              setQuery(fresh);
              run(next, fresh);
            }}
            options={datasets.map((d) => ({ value: d.id, label: d.title }))}
          />
        </Field>
      </div>

      <QueryEditor
        dataset={dataset}
        query={query}
        onChange={setQuery}
        choices={current?.choices ?? {}}
        today={data?.today}
      />

      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="secondary"
          loading={preview.isPending}
          onClick={() => run(datasetId, query)}
          data-testid="builder-preview"
        >
          {t('preview')}
        </Button>
        {/* A file made while a filter is left out would be wider than what was asked. */}
        {current && ran && ran.skipped === 0 && (
          <ExportButtons source={{ datasetId: ran.datasetId, query: ran.query }} />
        )}
      </div>
      {current && ran && ran.skipped > 0 && (
        <Banner tone="warning" title={t('notApplied', { count: ran.skipped })} />
      )}

      {preview.isError && (
        <p role="alert" className="text-body text-negative">
          {errorText(preview.error)}
        </p>
      )}
      {preview.isPending && (
        <div className="rounded-card border border-border bg-surface">
          <SkeletonTable rows={8} />
        </div>
      )}
      {current && !preview.isPending && <ResultTable data={current} label={t('preview')} />}

      <div className="border-t border-border pt-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (unfinished > 0) return;
            if (target && removed.length > 0) setConfirming(true);
            else submit();
          }}
        >
          <Field label={t('name')}>
            <Input
              value={name}
              maxLength={120}
              required
              onChange={(e) => setName(e.target.value)}
              data-testid="builder-name"
            />
          </Field>
          <Button
            type="submit"
            variant="primary"
            disabled={name.trim() === '' || unfinished > 0}
            loading={create.isPending || update.isPending}
            data-testid="builder-save"
          >
            {t(target ? 'saveChanges' : 'save')}
          </Button>
          {unfinished > 0 && (
            <p role="alert" className="text-callout text-negative">
              {t('finishFirst')}
            </p>
          )}
        </form>
      </div>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('willRemove')}
        description={removed.join(', ')}
        confirmLabel={t('saveAndRemove')}
        destructive
        onConfirm={() => {
          setConfirming(false);
          submit();
        }}
      />
    </div>
  );
}
