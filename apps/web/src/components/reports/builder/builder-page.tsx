'use client';

import type { QueryDef } from '@solarhr/module-reports/client';
import { Button, Card, Field, Input, Page, PageHeader, Select, Skeleton, toast } from '@solarhr/ui';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { trpc } from '../../../trpc/client';
import { LoadError } from '../../load-error';
import { useErrorText } from '../hooks';
import { ExportButtons } from './export-buttons';
import { QueryEditor, readyQuery, startQuery } from './query-editor';
import { ResultTable } from './result-table';
import type { DatasetView, SavedView } from './types';

/** Build a new report, or change one of your own (`?id=`). */
export function BuilderPage() {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const id = useSearchParams().get('id');
  const datasets = trpc.reports.builder.datasets.useQuery(undefined, { retry: false });
  const saved = trpc.reports.saved.get.useQuery(
    { id: id ?? '' },
    { retry: false, enabled: id !== null, refetchOnWindowFocus: false },
  );
  const loading = datasets.isLoading || (id !== null && saved.isLoading);
  const failed = datasets.isError ? datasets : saved.isError ? saved : null;
  return (
    <Page>
      <PageHeader
        title={t(id ? 'editTitle' : 'newTitle')}
        subtitle={t('builderHint')}
        back={{ href: '/staff/reports', label: t('back') }}
      />
      {loading && <Skeleton className="h-64" rounded="card" />}
      {failed && <LoadError query={failed} title={errorText(failed.error)} />}
      {datasets.data && datasets.data.length === 0 && <p className="text-body">{t('noData')}</p>}
      {datasets.data && datasets.data.length > 0 && !loading && !failed && (
        <Builder key={id ?? 'new'} datasets={datasets.data} saved={id ? saved.data : undefined} />
      )}
    </Page>
  );
}

function Builder({ datasets, saved }: { datasets: DatasetView[]; saved: SavedView | undefined }) {
  const t = useTranslations('reports.builder');
  const errorText = useErrorText();
  const router = useRouter();
  const utils = trpc.useUtils();
  // Employees is what most reports are of; a saved report keeps its own.
  const first = datasets.find((d) => d.id === (saved?.datasetId ?? 'people')) ?? datasets[0]!;
  const [datasetId, setDatasetId] = useState(first.id);
  const dataset = datasets.find((d) => d.id === datasetId) ?? first;
  const [query, setQuery] = useState<QueryDef>(() => saved?.query ?? startQuery(first));
  const [name, setName] = useState(saved?.name ?? '');
  const preview = trpc.reports.builder.preview.useMutation();
  const [ran, setRan] = useState<{ datasetId: string; query: QueryDef } | null>(null);

  const run = (of: string, what: QueryDef) => {
    const ready = readyQuery(what);
    setRan({ datasetId: of, query: ready });
    preview.mutate({ datasetId: of, query: ready });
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
    onSuccess: () => done(saved!.id),
    onError: failed,
  });
  const data = preview.data;
  const current = data && ran?.datasetId === datasetId ? data : undefined;

  return (
    <div className="flex flex-col gap-4">
      <Card padding="md">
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
      </Card>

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
        {current && ran && <ExportButtons source={ran} />}
      </div>

      {preview.isError && (
        <p role="alert" className="text-body text-negative">
          {errorText(preview.error)}
        </p>
      )}
      {preview.isPending && <Skeleton className="h-48" rounded="card" />}
      {current && !preview.isPending && <ResultTable data={current} label={t('preview')} />}

      <Card padding="md">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            const body = { name: name.trim(), query: readyQuery(query) };
            if (saved) update.mutate({ id: saved.id, ...body });
            else create.mutate({ datasetId, ...body });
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
            disabled={name.trim() === ''}
            loading={create.isPending || update.isPending}
            data-testid="builder-save"
          >
            {t(saved ? 'saveChanges' : 'save')}
          </Button>
        </form>
      </Card>
    </div>
  );
}
