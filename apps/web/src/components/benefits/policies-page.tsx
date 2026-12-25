'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  DataTable,
  EmptyState,
  Field,
  Input,
  Sheet,
  SheetContent,
  Skeleton,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { dayText, useBenefitAccess, useBenefitError, type PolicyRow } from './hooks';
import { PolicySheet } from './policy-sheet';
import { BenefitsNav } from './section-nav';

const col = createDataTableColumns<PolicyRow>();

/** Every insurance policy the company has, and how long each enrolment window stays open. */
export function PoliciesPage() {
  const t = useTranslations('benefits.policies');
  const kind = useTranslations('benefits.kind');
  const state = useTranslations('benefits.status.policy');
  const access = useBenefitAccess();
  const router = useRouter();
  const list = trpc.benefits.policies.list.useQuery(undefined, { retry: false });
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);

  const columns = useMemo(
    () =>
      [
        col.accessor('name', {
          id: 'name',
          header: t('name'),
          meta: { label: t('name'), primary: true },
          cell: (info) => (
            <span className="flex flex-col" data-testid="policy-row" data-id={info.row.original.id}>
              <span className="text-callout">{info.getValue()}</span>
              <span className="text-caption text-text-2">
                {info.row.original.insurer} · {info.row.original.policyNumber}
              </span>
            </span>
          ),
        }),
        col.accessor('kind', {
          id: 'kind',
          header: t('kind'),
          meta: { label: t('kind') },
          cell: (info) => kind(info.getValue()),
        }),
        col.accessor('periodFrom', {
          id: 'period',
          header: t('period'),
          meta: { label: t('period') },
          cell: (info) => `${dayText(info.getValue())} – ${dayText(info.row.original.periodTo)}`,
        }),
        col.accessor('status', {
          id: 'status',
          header: t('status'),
          meta: { label: t('status') },
          cell: (info) => (
            <Badge tone={info.getValue() === 'active' ? 'positive' : 'neutral'} icon={false}>
              {state(info.getValue())}
            </Badge>
          ),
        }),
      ] as DataTableColumn<PolicyRow>[],
    [t, kind, state],
  );

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.policyManage ? (
            <>
              <Button onClick={() => setSettings(true)} data-testid="window-settings">
                {t('windows')}
              </Button>
              <Button
                variant="primary"
                leading={<Plus />}
                onClick={() => setAdding(true)}
                data-testid="new-policy"
              >
                {t('new')}
              </Button>
            </>
          ) : undefined,
        }}
        above={
          <>
            <BenefitsNav />
            {list.isError && <LoadError query={list} />}
          </>
        }
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <DataTable<PolicyRow>
              data={list.data}
              columns={columns}
              getRowId={(r) => r.id}
              label={t('title')}
              selectable={false}
              onRowOpen={(r) => router.push(`/staff/benefits/policies/${r.id}`)}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                />
              }
              renderMobileRow={(r) => (
                <div className="flex flex-col gap-1 py-1" data-testid="policy-row" data-id={r.id}>
                  <span className="text-callout">{r.name}</span>
                  <span className="text-caption text-text-2">
                    {kind(r.kind)} · {state(r.status)} · {r.insurer}
                  </span>
                </div>
              )}
            />
          )
        }
      />
      {access.policyManage && (
        <>
          <PolicySheet
            open={adding}
            onClose={() => setAdding(false)}
            onSaved={(id) => router.push(`/staff/benefits/policies/${id}`)}
          />
          <WindowSettings open={settings} onClose={() => setSettings(false)} />
        </>
      )}
    </>
  );
}

function WindowSettings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('benefits.settings');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const current = trpc.benefits.policies.settings.useQuery(undefined, {
    enabled: open,
    retry: false,
  });
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const save = trpc.benefits.policies.saveSettings.useMutation({
    onSuccess: () => {
      toast({ title: tc('saved'), tone: 'positive' });
      void utils.benefits.invalidate();
      setValues({});
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  const fields = ['joinWindowDays', 'renewalWindowDays', 'eventWindowDays'] as const;
  const value = (f: (typeof fields)[number]) => values[f] ?? String(current.data?.[f] ?? '');

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={t('title')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              disabled={!current.data}
              onClick={() =>
                save.mutate({
                  joinWindowDays: Number(value('joinWindowDays')),
                  renewalWindowDays: Number(value('renewalWindowDays')),
                  eventWindowDays: Number(value('eventWindowDays')),
                })
              }
            >
              {tc('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {current.isError && <LoadError query={current} />}
          {fields.map((f) => (
            <Field key={f} label={t(f)} required>
              <Input
                inputMode="numeric"
                value={value(f)}
                onChange={(e) =>
                  setValues((v) => ({ ...v, [f]: e.target.value.replace(/\D/g, '').slice(0, 3) }))
                }
                aria-label={t(f)}
              />
            </Field>
          ))}
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
