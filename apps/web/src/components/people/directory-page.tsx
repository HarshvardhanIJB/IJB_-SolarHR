'use client';

import {
  Avatar,
  Badge,
  Button,
  Card,
  CardGrid,
  CollectionPage,
  DataTable,
  DescriptionList,
  FirstRun,
  GradePill,
  Page,
  PageHeader,
  SharedElement,
  createDataTableColumns,
  formatDate,
  sharedName,
  toast,
  useInspector,
  type DataTableView,
} from '@solarhr/ui';
import { Hash, Upload } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { NoAccess } from '../org/no-access';
import { useCan, useErrorText, useLookups, type DirectoryRow } from './hooks';
import { mayCheckExemptions } from './overtime-check-page';
import { PeopleSectionNav } from './section-nav';
import { LoadError } from '../load-error';
import { RowLink } from '../org/row-link';

type Completeness = 'complete' | 'incomplete' | 'unknown';

interface Row extends DirectoryRow {
  completeness: Completeness;
}

const helper = createDataTableColumns<Row>();

/** Location and manager are one click away in the column chooser; hidden by default to fit. */
const hidden = { location: false, managerName: false };

const statusTone = {
  active: 'positive',
  joining: 'neutral',
  exited: 'neutral',
  no_employment: 'neutral',
} as const;

const completenessOf = (row: DirectoryRow): Completeness =>
  row.missing === null ? 'unknown' : row.missing.length === 0 ? 'complete' : 'incomplete';

/** People → Directory: everybody the viewer may see, as a table or cards, with filters and an inspector. */
export function DirectoryPage() {
  const t = useTranslations('people.directory');
  const errorText = useErrorText();
  const { can } = useCan();
  const lookups = useLookups();
  const inspector = useInspector();
  const utils = trpc.useUtils();
  const list = trpc.people.directory.list.useQuery(undefined, { retry: false });
  const issue = trpc.people.job.issueMissingCodes.useMutation({
    onSuccess: (result) => {
      toast({
        title: t('codesIssued', { count: result.issued.length }),
        description:
          result.skipped.length > 0
            ? t('codesSkipped', { count: result.skipped.length })
            : undefined,
        tone: 'positive',
      });
      void utils.people.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const [views, setViews] = useState<DataTableView[]>(() => [
    { id: 'all', name: t('views.all'), state: { columnVisibility: hidden } },
    {
      id: 'incomplete',
      name: t('views.incomplete'),
      state: {
        columnFilters: [{ id: 'completeness', value: ['incomplete'] }],
        columnVisibility: hidden,
      },
    },
    {
      id: 'joining',
      name: t('views.joining'),
      state: { columnFilters: [{ id: 'status', value: ['joining'] }], columnVisibility: hidden },
    },
    {
      id: 'exited',
      name: t('views.exited'),
      state: { columnFilters: [{ id: 'status', value: ['exited'] }], columnVisibility: hidden },
    },
  ]);

  const rows: Row[] = useMemo(
    () => (list.data ?? []).map((row) => ({ ...row, completeness: completenessOf(row) })),
    [list.data],
  );
  const withoutCode = rows.filter(
    (row) =>
      row.level === 'full' &&
      !row.employeeCode &&
      row.status !== 'exited' &&
      row.status !== 'no_employment',
  ).length;

  // Stable, unlike the object around it: the columns are not rebuilt on every render.
  const openInspector = inspector.open;
  const open = useCallback(
    (row: Row) =>
      openInspector({
        key: row.personId,
        title: row.fullName,
        description: row.employeeCode ?? t('noCode'),
        content: <PersonInspector row={row} />,
      }),
    [openInspector, t],
  );

  const columns = useMemo(
    () => [
      helper.accessor('fullName', {
        header: t('cols.person'),
        meta: { label: t('cols.person'), primary: true },
        enableHiding: false,
        cell: (c) => (
          <span className="flex min-w-0 items-center gap-3">
            <SharedElement name={sharedName('person', c.row.original.personId)}>
              <Avatar name={c.getValue()} size="sm" decorative />
            </SharedElement>
            <RowLink
              href={`/staff/people/${c.row.original.personId}`}
              onPlainClick={() => open(c.row.original)}
              className="font-medium"
            >
              {c.getValue()}
            </RowLink>
          </span>
        ),
      }),
      helper.accessor((row) => row.employeeCode ?? '', {
        id: 'employeeCode',
        header: t('cols.code'),
        cell: (c) =>
          c.getValue() ? (
            <span className="code text-text-2">{c.getValue()}</span>
          ) : (
            <span className="text-text-2">{t('noCode')}</span>
          ),
        meta: { label: t('cols.code'), export: false },
      }),
      helper.accessor('title', {
        header: t('cols.title'),
        cell: (c) => c.getValue() ?? <span className="text-text-2">—</span>,
        meta: { label: t('cols.title') },
      }),
      helper.accessor('department', {
        header: t('cols.department'),
        filterFn: 'inSet',
        cell: (c) => c.getValue() ?? <span className="text-text-2">—</span>,
        meta: {
          label: t('cols.department'),
          filter: { options: lookups.departments.map((d) => ({ value: d.name, label: d.name })) },
        },
      }),
      helper.accessor('grade', {
        header: t('cols.grade'),
        filterFn: 'inSet',
        cell: (c) => (c.getValue() ? <GradePill grade={c.getValue()!} /> : null),
        sortFn: (a, b) => (a.original.gradeRank ?? 99) - (b.original.gradeRank ?? 99),
        meta: {
          label: t('cols.grade'),
          width: '96px',
          filter: { options: lookups.grades.map((g) => ({ value: g.code, label: g.label })) },
        },
      }),
      helper.accessor('entity', {
        header: t('cols.entity'),
        filterFn: 'inSet',
        cell: (c) => c.getValue() ?? <span className="text-text-2">—</span>,
        meta: {
          label: t('cols.entity'),
          filter: { options: lookups.entities.map((e) => ({ value: e.code, label: e.code })) },
        },
      }),
      helper.accessor('location', {
        header: t('cols.location'),
        filterFn: 'inSet',
        cell: (c) => c.getValue() ?? <span className="text-text-2">—</span>,
        meta: {
          label: t('cols.location'),
          filter: { options: lookups.locations.map((l) => ({ value: l.name, label: l.name })) },
        },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => <Badge tone={statusTone[c.getValue()]}>{t(`status.${c.getValue()}`)}</Badge>,
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['active', 'joining', 'exited', 'no_employment'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            })),
          },
          exportValue: (r) => t(`status.${(r as Row).status}`),
        },
      }),
      helper.accessor('managerName', {
        header: t('cols.manager'),
        cell: (c) => c.getValue() ?? <span className="text-text-2">—</span>,
        meta: { label: t('cols.manager') },
      }),
      helper.accessor('completeness', {
        header: t('cols.completeness'),
        filterFn: 'inSet',
        cell: (c) =>
          c.getValue() === 'incomplete' ? (
            <Badge tone="warning">
              {t('missingCount', { count: c.row.original.missing?.length ?? 0 })}
            </Badge>
          ) : c.getValue() === 'complete' ? (
            <Badge tone="positive">{t('completeness.complete')}</Badge>
          ) : (
            <span className="text-text-2">—</span>
          ),
        meta: {
          label: t('cols.completeness'),
          filter: {
            options: (['complete', 'incomplete', 'unknown'] as const).map((s) => ({
              value: s,
              label: t(`completeness.${s}`),
            })),
          },
          exportValue: (r) => t(`completeness.${(r as Row).completeness}`),
        },
      }),
    ],
    [t, lookups, open],
  );

  if (list.isError && list.error.data?.code === 'FORBIDDEN')
    return (
      <Page>
        <PageHeader title={t('title')} />
        <NoAccess />
      </Page>
    );
  const empty = !list.isLoading && rows.length === 0;

  return (
    <CollectionPage
      header={{
        title: t('title'),
        subtitle: list.data ? t('subtitle', { count: rows.length }) : t('subtitleLoading'),
        tabs: <PeopleSectionNav inHeader />,
        actions: (
          <>
            {can('people.employment.manage') && withoutCode > 0 && (
              <Button leading={<Hash />} loading={issue.isPending} onClick={() => issue.mutate()}>
                {t('issueCodes', { count: withoutCode })}
              </Button>
            )}
            {mayCheckExemptions(can) && (
              <Button asChild>
                <Link href="/staff/people/overtime-check">{t('overtimeCheck')}</Link>
              </Button>
            )}
            {can('people.import.manage') && (
              <Button asChild variant="primary" leading={<Upload />}>
                <Link href="/staff/people/import">{t('import')}</Link>
              </Button>
            )}
          </>
        ),
      }}
      above={
        list.isError ? (
          <LoadError query={list} title={t('loadFailed')}>
            {errorText(list.error)}
          </LoadError>
        ) : undefined
      }
      cards={
        <CardGrid>
          {rows.map((row) => (
            <PersonCard key={row.personId} row={row} onOpen={() => open(row)} />
          ))}
        </CardGrid>
      }
      table={
        list.isLoadingError ? null : empty ? (
          <FirstRun
            illustration="org"
            title={t('emptyTitle')}
            description={t('emptyBody')}
            action={
              can('people.import.manage') ? (
                <Button asChild variant="primary" leading={<Upload />}>
                  <Link href="/staff/people/import">{t('import')}</Link>
                </Button>
              ) : undefined
            }
          />
        ) : (
          <DataTable
            label={t('title')}
            data={rows}
            columns={columns}
            getRowId={(r) => r.personId}
            loading={list.isLoading}
            views={views}
            onSaveView={(v) => {
              setViews((vs) => [...vs, v]);
              toast({ title: t('viewSaved', { name: v.name }) });
            }}
            searchPlaceholder={t('search')}
            exportFileName="people"
            selectable={false}
            maxHeight="fill"
            onRowOpen={open}
            renderMobileRow={(p) => (
              <span className="flex items-center gap-3">
                <Avatar name={p.fullName} size="md" decorative />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{p.fullName}</span>
                  <span className="block truncate text-callout text-text-2">
                    {[p.title, p.department].filter(Boolean).join(' · ')}
                  </span>
                </span>
                {p.grade && <GradePill grade={p.grade} />}
              </span>
            )}
          />
        )
      }
    />
  );
}

/** One person as a card: avatar, name, title, department, grade and what is missing. */
function PersonCard({ row, onOpen }: { row: Row; onOpen: () => void }) {
  const t = useTranslations('people.directory');
  return (
    <Card
      interactive
      padding="sm"
      className="relative has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-focus"
    >
      <div className="flex items-start gap-3">
        <Avatar name={row.fullName} size="lg" decorative />
        <div className="min-w-0 flex-1">
          <p className="truncate text-headline">
            <RowLink
              href={`/staff/people/${row.personId}`}
              onPlainClick={onOpen}
              className="focus-visible:outline-none after:absolute after:inset-0"
            >
              {row.fullName}
            </RowLink>
          </p>
          <p className="truncate text-callout text-text-2">{row.title ?? '—'}</p>
          <p className="truncate text-callout text-text-2">{row.department ?? '—'}</p>
        </div>
        {row.grade && <GradePill grade={row.grade} />}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Badge tone={statusTone[row.status]}>{t(`status.${row.status}`)}</Badge>
        {row.completeness === 'incomplete' && (
          <Badge tone="warning">{t('missingCount', { count: row.missing?.length ?? 0 })}</Badge>
        )}
        {row.employeeCode && (
          <span className="code text-callout text-text-2">{row.employeeCode}</span>
        )}
      </div>
    </Card>
  );
}

/** Quick facts about a person, shown in the inspector so the list stays in context. */
function PersonInspector({ row }: { row: Row }) {
  const t = useTranslations('people.directory');
  const tm = useTranslations('people.items');
  const inspector = useInspector();
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-3">
        <Avatar name={row.fullName} size="xl" decorative />
        <div className="flex flex-wrap items-center gap-2">
          {row.grade && <GradePill grade={row.grade} />}
          <Badge tone={statusTone[row.status]}>{t(`status.${row.status}`)}</Badge>
          {row.level === 'basic' && <Badge>{t('reduced')}</Badge>}
        </div>
      </div>
      <DescriptionList
        columns={2}
        items={[
          { label: t('cols.title'), value: row.title ?? '—' },
          { label: t('cols.department'), value: row.department ?? '—' },
          { label: t('cols.entity'), value: row.entity ?? '—' },
          { label: t('cols.location'), value: row.location ?? '—' },
          { label: t('cols.manager'), value: row.managerName ?? '—' },
          {
            label: t('joined'),
            value: (
              <span className="num">{row.dateOfJoining ? formatDate(row.dateOfJoining) : '—'}</span>
            ),
          },
          { label: t('workEmail'), value: row.workEmail ?? '—' },
          ...(row.level === 'full'
            ? [{ label: t('phone'), value: <span className="num">{row.phone ?? '—'}</span> }]
            : []),
        ]}
      />
      {row.missing && row.missing.length > 0 && (
        <div>
          <h4 className="mb-2 text-callout font-medium text-text-2">{t('missingTitle')}</h4>
          <ul className="flex flex-wrap gap-2">
            {row.missing.map((key) => (
              <li key={key}>
                <Badge tone="warning">{tm(key)}</Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Button asChild variant="primary">
        <Link href={`/staff/people/${row.personId}`} onClick={() => inspector.close()}>
          {t('open')}
        </Link>
      </Button>
    </div>
  );
}
