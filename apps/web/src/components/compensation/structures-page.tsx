'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  Dialog,
  DialogContent,
  Field,
  FirstRun,
  Input,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import { SECTION_PATHS, STATUS_TONE, useCan, useCompError, type StructureRow } from './hooks';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<StructureRow>();

/** Salary structures: identity, the version in force, the grades they are the default of, and open drafts. */
export function StructuresPage() {
  const t = useTranslations('compensation.structures');
  const router = useRouter();
  const { can } = useCan();
  const list = trpc.compensation.structures.list.useQuery(undefined, { retry: false });
  const [creating, setCreating] = useState(false);

  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.structure'),
        cell: (c) => (
          <span className="flex items-baseline gap-2">
            <span className="font-medium">{c.getValue()}</span>
            <span className="code text-caption text-text-2">{c.row.original.code}</span>
          </span>
        ),
        meta: { label: t('cols.structure') },
      }),
      helper.accessor((r) => r.currentVersion?.versionNo ?? 0, {
        id: 'current',
        header: t('cols.current'),
        cell: (c) =>
          c.row.original.currentVersion ? (
            <span className="num">
              {t('versionSince', {
                no: c.row.original.currentVersion.versionNo,
                date: formatDate(c.row.original.currentVersion.effectiveFrom),
              })}
            </span>
          ) : (
            <span className="text-text-2">{t('noneInForce')}</span>
          ),
        meta: { label: t('cols.current') },
      }),
      helper.accessor((r) => r.gradeCodes.join(', '), {
        id: 'grades',
        header: t('cols.grades'),
        cell: (c) => c.getValue() || <span className="text-text-2">—</span>,
        meta: { label: t('cols.grades') },
      }),
      helper.accessor((r) => r.openVersion?.status ?? '', {
        id: 'open',
        header: t('cols.open'),
        cell: (c) =>
          c.row.original.openVersion ? (
            <Badge
              tone={STATUS_TONE[c.row.original.openVersion.status as keyof typeof STATUS_TONE]}
            >
              {t('openVersion', {
                no: c.row.original.openVersion.versionNo,
                status: t(`status.${c.row.original.openVersion.status}` as never),
              })}
            </Badge>
          ) : (
            <span className="text-text-2">—</span>
          ),
        meta: { label: t('cols.open') },
      }),
    ],
    [t],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = list.data ?? [];
  const failedRefresh = list.isError && !list.isLoadingError;
  const noGrades = !!list.data && rows.length > 0 && rows.every((r) => r.gradeCodes.length === 0);
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          tabs: <CompensationSectionNav inHeader />,
          subtitle: t('subtitle'),
          actions: can('compensation.structure.manage') ? (
            <Button variant="primary" leading={<Plus />} onClick={() => setCreating(true)}>
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={
          failedRefresh || noGrades ? (
            <div className="flex flex-col gap-4">
              {/* A refresh that failed leaves the list on screen with the error above it. */}
              {failedRefresh && <LoadError query={list} />}
              {noGrades && (
                <Banner tone="warning" title={t('noGradesTitle')}>
                  {t('noGradesBody')}
                </Banner>
              )}
            </div>
          ) : undefined
        }
        table={
          list.isLoadingError ? (
            <LoadError query={list} />
          ) : !list.isLoading && rows.length === 0 && !list.isError ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              searchPlaceholder={t('search')}
              exportFileName="salary-structures"
              selectable={false}
              onRowOpen={(r) => router.push(`${SECTION_PATHS.structures}/${r.id}`)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.name}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.currentVersion
                        ? t('versionSince', {
                            no: r.currentVersion.versionNo,
                            date: formatDate(r.currentVersion.effectiveFrom),
                          })
                        : t('noneInForce')}
                    </span>
                  </span>
                  {r.openVersion && (
                    <Badge tone="warning">{t(`status.${r.openVersion.status}` as never)}</Badge>
                  )}
                </span>
              )}
            />
          )
        }
      />
      <NewStructureDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}

function NewStructureDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('compensation.structures');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const router = useRouter();
  const utils = trpc.useUtils();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = trpc.compensation.structures.create.useMutation({
    onSuccess: (made) => {
      toast({ title: t('created'), tone: 'positive' });
      void utils.compensation.structures.invalidate();
      onOpenChange(false);
      router.push(`${SECTION_PATHS.structures}/${made.id}`);
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        title={t('newTitle')}
        description={t('newBody')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              onClick={() => {
                setError(null);
                create.mutate({ code, name });
              }}
            >
              {t('create')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            setError(null);
            create.mutate({ code, name });
          }}
        >
          <Field label={t('fields.code')} hint={t('fields.codeHint')} required>
            <Input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              className="code"
            />
          </Field>
          <Field label={t('fields.name')} required>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </form>
      </DialogContent>
    </Dialog>
  );
}
