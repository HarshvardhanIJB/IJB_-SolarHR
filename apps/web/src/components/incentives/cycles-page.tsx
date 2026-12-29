'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  DataTable,
  EmptyState,
  Field,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import {
  CYCLE_TONE,
  periodText,
  useIncentiveAccess,
  useIncentiveError,
  useMoney,
  type CycleRow,
} from './hooks';

const col = createDataTableColumns<CycleRow>();
const pad = (paise: string) => paise.padStart(15, '0');

/** Every incentive cycle, newest first, with the stage it is at. */
export function CyclesPage() {
  const t = useTranslations('incentives.cycles');
  const status = useTranslations('incentives.cycleStatus');
  const access = useIncentiveAccess();
  const money = useMoney();
  const router = useRouter();
  const list = trpc.incentives.cycles.list.useQuery({}, { retry: false });
  const [opening, setOpening] = useState(false);
  const columns = useMemo(
    () =>
      [
        col.accessor((r) => `${r.serial} ${r.schemeName}`, {
          id: 'cycle',
          header: t('cycle'),
          meta: { label: t('cycle'), primary: true },
          cell: (info) => {
            const r = info.row.original;
            return (
              <span className="flex flex-col" data-testid="cycle-row" data-id={r.id}>
                <span className="text-callout">{r.schemeName}</span>
                <span className="text-caption text-text-2">{r.serial}</span>
              </span>
            );
          },
        }),
        col.accessor('periodFrom', {
          id: 'period',
          header: t('period'),
          meta: { label: t('period') },
          cell: (info) => periodText(info.row.original.periodFrom, info.row.original.periodTo),
        }),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: { label: t('status') },
          cell: (info) => (
            <Badge tone={CYCLE_TONE[info.getValue()] ?? 'neutral'} icon={false}>
              <span data-testid="cycle-status" data-status={info.getValue()}>
                {status(info.getValue() as never)}
              </span>
            </Badge>
          ),
        }),
        col.accessor('people', {
          id: 'people',
          header: t('people'),
          meta: { label: t('people'), align: 'right' },
          cell: (info) => <span className="num">{info.getValue()}</span>,
        }),
        col.accessor((r) => pad(r.totalPaise), {
          id: 'total',
          header: t('total'),
          meta: { label: t('total'), align: 'right' },
          cell: (info) => <span className="num">{money(info.row.original.totalPaise)}</span>,
        }),
      ] as DataTableColumn<CycleRow>[],
    [t, status, money],
  );
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: (
            <>
              {access.schemeRead && (
                <Button asChild data-testid="go-schemes">
                  <Link href="/staff/incentives/schemes">{t('schemes')}</Link>
                </Button>
              )}
              {access.inputRead && (
                <Button asChild data-testid="go-inputs">
                  <Link href="/staff/incentives/inputs">{t('inputs')}</Link>
                </Button>
              )}
              {access.prepare && (
                <Button
                  variant="primary"
                  leading={<Plus />}
                  onClick={() => setOpening(true)}
                  data-testid="open-cycle"
                >
                  {t('open')}
                </Button>
              )}
            </>
          ),
        }}
        above={list.isError ? <LoadError query={list} /> : undefined}
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <DataTable<CycleRow>
              data={list.data}
              columns={columns}
              getRowId={(r) => r.id}
              label={t('title')}
              selectable={false}
              rowHref={(r) => `/staff/incentives/cycles/${r.id}`}
              onRowOpen={(r) => router.push(`/staff/incentives/cycles/${r.id}`)}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                />
              }
              renderMobileRow={(r) => (
                <div className="flex flex-col gap-1.5 py-1" data-testid="cycle-row" data-id={r.id}>
                  <div className="flex items-start justify-between gap-3">
                    <span className="min-w-0 text-callout">{r.schemeName}</span>
                    <span className="num shrink-0 text-callout">{money(r.totalPaise)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={CYCLE_TONE[r.status] ?? 'neutral'} icon={false}>
                      <span data-testid="cycle-status" data-status={r.status}>
                        {status(r.status as never)}
                      </span>
                    </Badge>
                    <span className="text-caption text-text-2">
                      {periodText(r.periodFrom, r.periodTo)}
                    </span>
                  </div>
                </div>
              )}
            />
          )
        }
      />
      {access.prepare && <OpenSheet open={opening} onClose={() => setOpening(false)} />}
    </>
  );
}

function OpenSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('incentives.openCycle');
  const tc = useTranslations('incentives.common');
  const errorText = useIncentiveError();
  const utils = trpc.useUtils();
  const router = useRouter();
  const schemes = trpc.incentives.schemes.list.useQuery(undefined, { retry: false, enabled: open });
  const [schemeId, setSchemeId] = useState<string | null>(null);
  const [route, setRoute] = useState<'next_regular' | 'off_cycle'>('next_regular');
  const [error, setError] = useState<string | null>(null);
  const create = trpc.incentives.cycles.create.useMutation({
    onSuccess: (r) => {
      toast({ title: t('opened', { serial: r.serial }), tone: 'positive' });
      void utils.incentives.invalidate();
      onClose();
      router.push(`/staff/incentives/cycles/${r.id}`);
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        description={t('body')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={create.isPending}
              onClick={() => {
                setError(null);
                if (!schemeId) return setError(tc('incomplete'));
                create.mutate({ schemeId, route });
              }}
              data-testid="open-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('scheme')} required>
            <Select
              value={schemeId ?? ''}
              onValueChange={setSchemeId}
              options={(schemes.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
              placeholder={t('pickScheme')}
              aria-label={t('scheme')}
            />
          </Field>
          <Field label={t('route')} hint={t('routeHint')}>
            <Select
              value={route}
              onValueChange={(v) => setRoute(v as 'next_regular' | 'off_cycle')}
              options={[
                { value: 'next_regular', label: t('routeRegular') },
                { value: 'off_cycle', label: t('routeOffCycle') },
              ]}
              aria-label={t('route')}
            />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
