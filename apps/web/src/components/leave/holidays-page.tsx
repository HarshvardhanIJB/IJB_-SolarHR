'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  DataTable,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  FirstRun,
  Input,
  Select,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { CalendarPlus, FileSpreadsheet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { useAccess, useErrorText, type CalendarRow } from './hooks';
import { LeaveSectionNav } from './section-nav';
import { LoadError } from '../load-error';

const helper = createDataTableColumns<CalendarRow>();
type Scope = 'all' | 'legal_entity' | 'state' | 'location';

/** Holiday calendars by year, with where each applies and what is published (LVE-01). */
export function HolidaysPage() {
  const t = useTranslations('leave.holidays');
  const errorText = useErrorText();
  const access = useAccess();
  const router = useRouter();
  const list = trpc.leave.calendars.list.useQuery({}, { retry: false });
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [creating, setCreating] = useState(false);

  const scopeText = (c: CalendarRow) =>
    c.scopeType === 'all'
      ? t('scopes.all')
      : `${t(`scopes.${c.scopeType as 'state'}`)}: ${c.scopeLabel}`;

  const columns = useMemo(
    () => [
      helper.accessor('year', { header: t('year'), meta: { label: t('year') } }),
      helper.accessor('name', { header: t('name'), meta: { label: t('name') } }),
      helper.display({
        id: 'applies',
        header: t('appliesTo'),
        cell: (c) => scopeText(c.row.original),
        meta: { label: t('appliesTo'), exportValue: (r) => scopeText(r as CalendarRow) },
      }),
      helper.display({
        id: 'published',
        header: t('published'),
        cell: (c) =>
          c.row.original.published ? (
            <Badge tone="positive">
              {t('holidayCount', { count: c.row.original.published.holidayCount })}
            </Badge>
          ) : (
            <Badge tone="neutral" icon={false}>
              {t('notPublished')}
            </Badge>
          ),
        meta: { label: t('published') },
      }),
      helper.display({
        id: 'open',
        header: t('change'),
        cell: (c) =>
          c.row.original.open ? (
            <Badge
              tone={c.row.original.open.status === 'pending' ? 'accent' : 'warning'}
              icon={false}
            >
              {t(`versionStates.${c.row.original.open.status as 'draft'}`)}
            </Badge>
          ) : null,
        meta: { label: t('change') },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.holidayManage ? (
            <>
              <Button asChild leading={<FileSpreadsheet />}>
                <Link href="/staff/leave/holidays/import">{t('import')}</Link>
              </Button>
              <Button
                variant="primary"
                leading={<CalendarPlus />}
                onClick={() => setCreating(true)}
                data-testid="new-calendar"
              >
                {t('new')}
              </Button>
            </>
          ) : undefined,
        }}
        above={
          <>
            <LeaveSectionNav />
            {list.isError && <LoadError query={list} title={errorText(list.error)} />}
          </>
        }
        table={
          list.isLoadingError ? null : !list.isLoading && rows.length === 0 ? (
            <FirstRun
              illustration="calendar"
              title={t('emptyTitle')}
              description={t('emptyText')}
              action={
                access.holidayManage ? (
                  <Button variant="primary" onClick={() => setCreating(true)}>
                    {t('new')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              selectable={false}
              searchPlaceholder={t('search')}
              onRowOpen={(r) => router.push(`/staff/leave/holidays/${r.id}`)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.name}</span>
                    <span className="block truncate text-callout text-text-2">
                      {r.year} · {scopeText(r)}
                    </span>
                  </span>
                  {r.published ? (
                    <Badge tone="positive">
                      {t('holidayCount', { count: r.published.holidayCount })}
                    </Badge>
                  ) : null}
                </span>
              )}
            />
          )
        }
      />
      {creating && (
        <NewCalendar
          onClose={() => setCreating(false)}
          onCreated={(id) => router.push(`/staff/leave/holidays/${id}`)}
        />
      )}
    </>
  );
}

function NewCalendar({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const t = useTranslations('leave.holidays');
  const errorText = useErrorText();
  const today = useOrgToday();
  const utils = trpc.useUtils();
  const places = trpc.leave.calendars.places.useQuery(undefined, { retry: false });
  const create = trpc.leave.calendars.create.useMutation();
  const [year, setYear] = useState(today.slice(0, 4));
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [ref, setRef] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const states = [
    ...new Set(
      (places.data?.locations ?? []).map((l) => l.stateCode).filter((x): x is string => !!x),
    ),
  ];
  const refOptions =
    scope === 'legal_entity'
      ? (places.data?.entities ?? []).map((e) => ({ value: e.id, label: e.name }))
      : scope === 'location'
        ? (places.data?.locations ?? []).map((l) => ({ value: l.id, label: l.name }))
        : scope === 'state'
          ? states.map((s) => ({ value: s, label: s }))
          : [];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('newTitle')}
        description={t('newBody')}
        footer={
          <>
            <DialogClose asChild>
              <Button>{t('cancel')}</Button>
            </DialogClose>
            <Button
              variant="primary"
              loading={create.isPending}
              disabled={
                name.trim().length < 2 || !/^\d{4}$/.test(year) || (scope !== 'all' && !ref)
              }
              onClick={async () => {
                setFailure(null);
                try {
                  const made = await create.mutateAsync({
                    year: Number(year),
                    name,
                    scopeType: scope,
                    scopeRef: scope === 'all' ? null : ref,
                  });
                  await utils.leave.calendars.invalidate();
                  toast({ tone: 'positive', title: t('created') });
                  onCreated(made.id);
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
            >
              {t('create')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {failure && <Banner tone="negative" title={failure} />}
          <div className="grid grid-cols-[96px_1fr] gap-3">
            <Field label={t('year')}>
              <Input
                inputMode="numeric"
                value={year}
                onChange={(e) => setYear(e.target.value)}
                maxLength={4}
              />
            </Field>
            <Field label={t('name')}>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
            </Field>
          </div>
          <Field label={t('appliesTo')}>
            <Select
              aria-label={t('appliesTo')}
              value={scope}
              onValueChange={(v) => {
                setScope(v as Scope);
                setRef('');
              }}
              options={(['all', 'legal_entity', 'state', 'location'] as const).map((value) => ({
                value,
                label: t(`scopes.${value}`),
              }))}
            />
          </Field>
          {scope !== 'all' && (
            <Field label={t('place')}>
              <Select
                aria-label={t('place')}
                value={ref}
                onValueChange={setRef}
                placeholder={t('pickPlace')}
                options={refOptions}
              />
            </Field>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
