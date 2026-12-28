'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  createDataTableColumns,
  DataTable,
  DatePicker,
  Field,
  FirstRun,
  Input,
  MoneyInput,
  Sheet,
  SheetContent,
  formatDate,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CompensationSectionNav } from './section-nav';
import { NoAccess } from './no-access';
import { rupees, useCan, useCompError, useDefaultDate, type CompOutputs } from './hooks';

type CycleRow = CompOutputs['increments']['cycles'][number];
const helper = createDataTableColumns<CycleRow>();

/** Increment cycles: a date and a budget each, with how many proposals wait and how many were approved. */
export function IncrementsPage() {
  const t = useTranslations('compensation.increments');
  const { can } = useCan();
  const router = useRouter();
  const list = trpc.compensation.increments.cycles.useQuery(undefined, { retry: false });
  const [opening, setOpening] = useState(false);
  const manage = can('compensation.increment.manage');

  const columns = useMemo(
    () => [
      helper.accessor('name', {
        header: t('cols.name'),
        cell: (c) => <span className="font-medium">{c.getValue()}</span>,
        meta: { label: t('cols.name') },
      }),
      helper.accessor('effectiveFrom', {
        header: t('cols.effective'),
        cell: (c) => <span className="num">{formatDate(c.getValue())}</span>,
        meta: { label: t('cols.effective') },
      }),
      helper.accessor('status', {
        header: t('cols.status'),
        filterFn: 'inSet',
        cell: (c) => (
          <Badge tone={c.getValue() === 'open' ? 'accent' : 'neutral'}>
            {t(`status.${c.getValue() as 'open'}` as never)}
          </Badge>
        ),
        meta: {
          label: t('cols.status'),
          filter: {
            options: (['open', 'closed'] as const).map((s) => ({
              value: s,
              label: t(`status.${s}`),
            })),
          },
        },
      }),
      helper.accessor((r) => r.counts.pending, {
        id: 'waiting',
        header: t('cols.waiting'),
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: { label: t('cols.waiting'), align: 'right' },
      }),
      helper.accessor((r) => r.counts.applied, {
        id: 'approved',
        header: t('cols.approved'),
        cell: (c) => <span className="num">{c.getValue()}</span>,
        meta: { label: t('cols.approved'), align: 'right' },
      }),
      ...(manage
        ? [
            helper.accessor((r) => r.budgetPaise ?? '', {
              id: 'budget',
              header: t('cols.budget'),
              cell: (c) => <span className="num">{rupees(c.getValue())}</span>,
              meta: { label: t('cols.budget'), align: 'right' },
            }),
            helper.accessor((r) => r.usedPaise ?? '', {
              id: 'used',
              header: t('cols.used'),
              cell: (c) => <span className="num">{rupees(c.getValue())}</span>,
              meta: { label: t('cols.used'), align: 'right' },
            }),
          ]
        : []),
    ],
    [t, manage],
  );

  if (list.isLoadingError && list.error.data?.code === 'FORBIDDEN') return <NoAccess />;
  const rows = list.data ?? [];
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: manage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setOpening(true)}
              data-testid="open-cycle"
            >
              {t('openCycle')}
            </Button>
          ) : undefined,
        }}
        above={
          <div className="flex flex-col gap-4">
            <CompensationSectionNav />
            {list.isError && !list.isLoadingError && <LoadError query={list} />}
          </div>
        }
        table={
          list.isLoadingError ? (
            <LoadError query={list} />
          ) : list.data && rows.length === 0 ? (
            <FirstRun illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
          ) : (
            <DataTable
              label={t('title')}
              data={rows}
              columns={columns}
              getRowId={(r) => r.id}
              loading={!list.data}
              searchPlaceholder={t('search')}
              selectable={false}
              rowHref={(r) => `/staff/compensation/increments/${r.id}`}
              onRowOpen={(r) => router.push(`/staff/compensation/increments/${r.id}`)}
              renderMobileRow={(r) => (
                <span className="flex items-center gap-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-medium">{r.name}</span>
                    <span className="block truncate text-callout text-text-2">
                      {formatDate(r.effectiveFrom)}
                    </span>
                  </span>
                  <Badge tone={r.status === 'open' ? 'accent' : 'neutral'}>
                    {t(`status.${r.status as 'open'}` as never)}
                  </Badge>
                </span>
              )}
            />
          )
        }
      />
      {opening && <OpenCycleSheet onClose={() => setOpening(false)} />}
    </>
  );
}

function OpenCycleSheet({ onClose }: { onClose: () => void }) {
  const t = useTranslations('compensation.increments');
  const tc = useTranslations('compensation.common');
  const errorText = useCompError();
  const utils = trpc.useUtils();
  const [name, setName] = useState('');
  const [from, setFrom] = useDefaultDate();
  const dates = trpc.compensation.revisions.dates.useQuery(undefined, { retry: false });
  const [budget, setBudget] = useState<bigint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempted, setAttempted] = useState(false);
  const open = trpc.compensation.increments.open.useMutation({
    onSuccess: () => {
      toast({ title: t('opened'), tone: 'positive' });
      void utils.compensation.increments.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    setAttempted(true);
    if (name.trim().length < 3 || !from || !budget) return;
    open.mutate({
      cycle: { name: name.trim(), effectiveFrom: from, budget: budget.toString() },
    });
  };
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('openTitle')}
        description={t('openBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button variant="primary" loading={open.isPending} onClick={submit}>
              {t('openCycle')}
            </Button>
          </>
        }
      >
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          {dates.isError && <LoadError query={dates} />}
          <Field label={t('fields.name')} required>
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('fields.effective')} required>
            <DatePicker
              value={from}
              onValueChange={setFrom}
              {...(dates.data?.taxYearStart ? { min: dates.data.taxYearStart } : {})}
              clearable={false}
            />
          </Field>
          <Field label={t('fields.budget')} hint={t('fields.budgetHint')} required>
            <MoneyInput value={budget} onValueChange={setBudget} aria-label={t('fields.budget')} />
          </Field>
          {attempted && (name.trim().length < 3 || !from || !budget) && (
            <Banner tone="negative" title={t('incomplete')} />
          )}
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
