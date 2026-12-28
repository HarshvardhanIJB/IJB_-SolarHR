'use client';

import {
  Button,
  Card,
  Combobox,
  DataTable,
  DatePicker,
  EmptyState,
  Field,
  Page,
  PageHeader,
  PageSkeleton,
  SegmentedControl,
  Select,
  Sheet,
  SheetContent,
  createDataTableColumns,
  toast,
  useIsPhone,
} from '@solarhr/ui';
import { Download, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useCan } from '../org/hooks';
import { useOrgToday } from '../org-today';
import { LoadError } from '../load-error';
import { dayFirst, downloadBase64, useErrorText, useRefresh, type TrackingRow } from './hooks';
import { ErrorBanner, StateBadge } from './parts';

const helper = createDataTableColumns<TrackingRow>();

function AssignSheet({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('learning.tracking');
  const errorText = useErrorText();
  const refresh = useRefresh();
  const today = useOrgToday();
  const people = trpc.learning.assignments.people.useQuery(undefined, { enabled: open });
  const trainings = trpc.learning.catalogue.trainings.useQuery(undefined, { enabled: open });
  const [chosen, setChosen] = useState<string[]>([]);
  const [trainingId, setTrainingId] = useState('');
  const [dueOn, setDueOn] = useState<string | null>(null);
  const assign = trpc.learning.assignments.assign.useMutation({
    onSuccess: (result) => {
      void refresh();
      toast({
        tone: 'positive',
        title: t('assigned', { count: result.assigned }),
        ...(result.skipped > 0 ? { description: t('skipped', { count: result.skipped }) } : {}),
      });
      onOpenChange(false);
    },
  });
  const { reset } = assign;
  useEffect(() => {
    if (!open) return;
    setChosen([]);
    setTrainingId('');
    setDueOn(null);
    reset();
  }, [open, reset]);
  const valid = chosen.length > 0 && trainingId !== '' && dueOn !== null;
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        title={t('assignTitle')}
        footer={
          <>
            <Button onClick={() => onOpenChange(false)}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={assign.isPending}
              disabled={!valid}
              onClick={() => assign.mutate({ personIds: chosen, trainingId, dueOn: dueOn! })}
              data-testid="assign-save"
            >
              {t('assign')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-5" data-testid="assign-sheet">
          <Field label={t('who')} required>
            <Combobox
              multiple
              aria-label={t('who')}
              placeholder={t('choose')}
              value={chosen}
              onValueChange={setChosen}
              options={(people.data ?? []).map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('training')} required>
            <Select
              aria-label={t('training')}
              placeholder={t('choose')}
              value={trainingId}
              onValueChange={setTrainingId}
              options={(trainings.data ?? [])
                .filter((x) => x.active)
                .map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('dueOn')} required>
            <DatePicker
              aria-label={t('dueOn')}
              value={dueOn}
              onValueChange={setDueOn}
              min={today}
              today={today}
            />
          </Field>
          {assign.isError && <ErrorBanner text={errorText(assign.error)} testId="assign-error" />}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Where mandatory training stands, for the viewer's team or everyone in their scope. */
export function TrackingPage() {
  const t = useTranslations('learning.tracking');
  const ts = useTranslations('learning.states');
  const errorText = useErrorText();
  const { can } = useCan();
  const router = useRouter();
  const phone = useIsPhone();
  const [view, setView] = useState<'team' | 'company' | null>(null);
  const [trainingId, setTrainingId] = useState('all');
  const [assigning, setAssigning] = useState(false);
  // The first answer says whether the viewer reaches beyond their own line.
  const asked = view ?? 'company';
  const query = trpc.learning.assignments.tracking.useQuery(
    { view: asked, ...(trainingId === 'all' ? {} : { trainingId }) },
    { retry: false },
  );
  const trainings = trpc.learning.catalogue.trainings.useQuery(undefined, { retry: false });
  const exporter = trpc.learning.assignments.export.useMutation({
    onSuccess: (file) => downloadBase64(file.fileName, file.base64),
    onError: (error) => toast({ tone: 'negative', title: errorText(error) }),
  });
  const columns = useMemo(
    () => [
      helper.accessor('personName', {
        header: t('person'),
        meta: { label: t('person'), primary: true },
        cell: (info) => (
          <Link
            href={`/staff/learning/people/${info.row.original.personId}`}
            className="text-accent-ink"
          >
            {info.getValue()}
          </Link>
        ),
      }),
      helper.accessor('department', {
        header: t('department'),
        meta: { label: t('department') },
      }),
      helper.accessor('trainingName', {
        header: t('training'),
        meta: { label: t('training') },
      }),
      helper.accessor('state', {
        header: t('status'),
        filterFn: 'inSet',
        meta: {
          label: t('status'),
          filter: {
            options: (['overdue', 'due', 'assigned', 'done'] as const).map((value) => ({
              value,
              label: ts(value),
            })),
          },
          exportValue: (row) => ts((row as TrackingRow).state),
        },
        cell: (info) => <StateBadge state={info.getValue()} />,
      }),
      helper.accessor('dueOn', {
        header: t('dueOn'),
        meta: { label: t('dueOn') },
        cell: (info) => dayFirst(info.getValue()),
      }),
    ],
    [t, ts],
  );
  if (query.isLoading && !query.data) {
    return <PageSkeleton kind="collection" label={t('loading')} />;
  }
  if (!query.data) {
    return (
      <Page>
        <LoadError query={query} />
      </Page>
    );
  }
  const data = query.data;
  // Someone who reaches only their own line sees (and exports) it as their team.
  const shown = data.companyView ? asked : 'team';
  return (
    <Page>
      <div data-testid="tracking-page">
        <PageHeader
          title={t('title')}
          subtitle={t('subtitle')}
          actions={
            <>
              <Button
                leading={<Download />}
                loading={exporter.isPending}
                onClick={() =>
                  exporter.mutate({
                    view: shown,
                    ...(trainingId === 'all' ? {} : { trainingId }),
                  })
                }
                data-testid="tracking-export"
              >
                {t('export')}
              </Button>
              {can('learning.assignment.manage') && (
                <Button
                  variant="primary"
                  leading={<Plus />}
                  onClick={() => setAssigning(true)}
                  data-testid="assign-open"
                >
                  {t('assignAction')}
                </Button>
              )}
            </>
          }
        />
        <div className="mb-4 flex flex-wrap items-end gap-3">
          {data.companyView && data.hasTeam && (
            <SegmentedControl
              aria-label={t('view')}
              value={asked}
              onValueChange={setView}
              options={[
                { value: 'team', label: t('myTeam') },
                { value: 'company', label: t('everyone') },
              ]}
            />
          )}
          <Select
            aria-label={t('training')}
            value={trainingId}
            onValueChange={setTrainingId}
            options={[
              { value: 'all', label: t('allTrainings') },
              ...(trainings.data ?? []).map((x) => ({ value: x.id, label: x.name })),
            ]}
          />
        </div>
        <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4" data-testid="tracking-counts">
          {(['overdue', 'due', 'assigned', 'done'] as const).map((state) => (
            <Card key={state} className="flex flex-col gap-1">
              <span className="text-callout text-text-2">{ts(state)}</span>
              <span className="text-title-2 font-semibold text-text" data-testid={`count-${state}`}>
                {data.counts[state]}
              </span>
            </Card>
          ))}
        </div>
        {data.rows.length === 0 ? (
          <EmptyState illustration="done" title={t('emptyTitle')} description={t('emptyText')} />
        ) : (
          <DataTable
            label={t('title')}
            data={data.rows}
            columns={columns}
            getRowId={(r) => r.id}
            selectable={false}
            // On a phone the whole card is one button, so it opens the record and holds no link.
            {...(phone
              ? {
                  rowHref: (row: TrackingRow) => `/staff/learning/people/${row.personId}`,
                  onRowOpen: (row: TrackingRow) =>
                    router.push(`/staff/learning/people/${row.personId}`),
                }
              : {})}
            renderMobileRow={(row) => (
              <span className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-body font-medium text-text">{row.personName}</span>
                  <StateBadge state={row.state} />
                </span>
                <span className="text-body text-text">{row.trainingName}</span>
                <span className="text-callout text-text-2">
                  {t('dueOn')} {dayFirst(row.dueOn)}
                  {row.department ? ` · ${row.department}` : ''}
                </span>
              </span>
            )}
          />
        )}
      </div>
      <AssignSheet open={assigning} onOpenChange={setAssigning} />
    </Page>
  );
}
