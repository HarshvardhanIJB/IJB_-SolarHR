'use client';

import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  Field,
  Page,
  PageHeader,
  SearchField,
  Select,
  Skeleton,
  type DataTableColumn,
} from '@solarhr/ui';
import { Download, Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { day, useErrorText, useFail, useNs } from '../records/shared';
import { AssetForm } from './asset-form';
import { AssetsNav } from './nav';
import { ASSET_STATUSES, type AssetStatus } from '@solarhr/module-assets/pure';
import { LoadError } from '../load-error';
import { isId, useUrlParam } from '../org/url-params';
import { RowLink } from '../org/row-link';

export const statusTone = {
  in_stock: 'positive',
  issued: 'accent',
  under_repair: 'warning',
  lost: 'negative',
  retired: 'neutral',
} as const;

const ALL = 'all';

export function RegisterPage() {
  const t = useNs('assets.register');
  const ts = useNs('assets.status');
  const router = useRouter();
  const errorText = useErrorText();
  const fail = useFail();
  // Kept out of the address: the search also matches the holder's name.
  const [q, setQ] = useState('');
  const [status, setStatus] = useUrlParam<string>('status', ALL, [ALL, ...ASSET_STATUSES]);
  const [typeId, setTypeId] = useUrlParam<string>('type', ALL, isId);
  const [departmentId, setDepartmentId] = useUrlParam<string>('department', ALL, isId);
  const [adding, setAdding] = useState(false);
  const filters = {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(status !== ALL ? { status: status as AssetStatus } : {}),
    ...(typeId !== ALL ? { typeId } : {}),
    ...(departmentId !== ALL ? { departmentId } : {}),
  };
  const options = trpc.assets.options.useQuery(undefined, { retry: false });
  const types = trpc.assets.types.list.useQuery(undefined, { retry: false });
  const query = trpc.assets.register.list.useQuery(filters, {
    retry: false,
    placeholderData: (previous) => previous,
  });
  const exporter = trpc.assets.register.export.useMutation();
  const download = () =>
    exporter.mutate(filters, {
      onSuccess: (file) => {
        const link = document.createElement('a');
        link.href = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${file.base64}`;
        link.download = file.fileName;
        link.click();
      },
      onError: fail,
    });

  type Item = NonNullable<typeof query.data>[number];
  const columns: DataTableColumn<Item>[] = [
    {
      id: 'tag',
      accessorKey: 'tag',
      header: t('tag'),
      meta: { label: t('tag'), primary: true },
      cell: ({ row }) => (
        <RowLink href={`/staff/assets/${row.original.id}`} className="text-accent-ink">
          {row.original.tag}
        </RowLink>
      ),
    },
    { id: 'type', accessorKey: 'typeName', header: t('type'), meta: { label: t('type') } },
    { id: 'name', accessorKey: 'name', header: t('name'), meta: { label: t('name') } },
    {
      id: 'status',
      accessorKey: 'status',
      header: t('status'),
      meta: { label: t('status') },
      cell: ({ row }) => (
        <Badge tone={statusTone[row.original.status]}>{ts(row.original.status)}</Badge>
      ),
    },
    {
      id: 'holder',
      accessorFn: (r) => r.holderName ?? '',
      header: t('holder'),
      meta: { label: t('holder') },
      cell: ({ row }) => row.original.holderName ?? t('stock'),
    },
    {
      id: 'warranty',
      accessorFn: (r) => r.warrantyEnd ?? '',
      header: t('warranty'),
      meta: { label: t('warranty') },
      cell: ({ row }) => (row.original.warrantyEnd ? day(row.original.warrantyEnd) : '—'),
    },
  ];

  const filter = (
    label: string,
    value: string,
    set: (v: string) => void,
    list: { value: string; label: string }[],
  ) => (
    <Field label={label}>
      <Select
        value={value}
        onValueChange={set}
        options={[{ value: ALL, label: t('any') }, ...list]}
      />
    </Field>
  );

  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <>
            {query.isSuccess && (
              <Button
                leading={<Download aria-hidden="true" />}
                loading={exporter.isPending}
                onClick={download}
                data-testid="asset-export"
              >
                {t('export')}
              </Button>
            )}
            {options.data?.can.manage && (
              <Button
                variant="primary"
                leading={<Plus aria-hidden="true" />}
                onClick={() => setAdding(true)}
              >
                {t('add')}
              </Button>
            )}
          </>
        }
        tabs={<AssetsNav inHeader />}
      />
      <div className="mb-4 grid gap-3 sm:grid-cols-4">
        <Field label={t('search')}>
          <SearchField value={q} onValueChange={setQ} aria-label={t('search')} />
        </Field>
        {filter(
          t('status'),
          status,
          setStatus,
          ASSET_STATUSES.map((s) => ({ value: s, label: ts(s) })),
        )}
        {filter(
          t('type'),
          typeId,
          setTypeId,
          (types.data ?? [])
            .filter((x) => x.family === 'equipment')
            .map((x) => ({ value: x.id, label: x.name })),
        )}
        {filter(
          t('department'),
          departmentId,
          setDepartmentId,
          (options.data?.departments ?? []).map((d) => ({ value: d.id, label: d.name })),
        )}
      </div>
      {query.isError && (
        <div className="mb-4">
          <LoadError query={query} title={errorText(query.error)} />
        </div>
      )}
      {query.isLoading ? (
        <Skeleton className="h-64 w-full" rounded="card" />
      ) : query.isLoadingError ? null : query.data!.length === 0 ? (
        <Card>
          <EmptyState illustration="search" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <DataTable
          data={query.data!}
          columns={columns}
          getRowId={(r) => r.id}
          label={t('table')}
          selectable={false}
          onRowOpen={(r) => router.push(`/staff/assets/${r.id}`)}
          // The whole card is one button, so it carries no link of its own.
          renderMobileRow={(r) => (
            <span className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{r.tag}</span>
                <span className="block truncate text-callout text-text-2">
                  {r.typeName} · {r.name}
                </span>
                <span className="block truncate text-callout text-text-2">
                  {r.holderName ?? t('stock')}
                </span>
              </span>
              <Badge tone={statusTone[r.status]}>{ts(r.status)}</Badge>
            </span>
          )}
        />
      )}
      <AssetForm open={adding} onOpenChange={setAdding} />
    </Page>
  );
}
