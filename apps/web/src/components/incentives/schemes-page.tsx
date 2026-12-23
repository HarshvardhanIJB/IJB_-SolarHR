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
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  createDataTableColumns,
  toast,
  type DataTableColumn,
} from '@solarhr/ui';
import { DatePicker } from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useMemo, useState } from 'react';
import { KINDS, type Kind } from '@solarhr/module-incentives/client';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayText, useIncentiveAccess, useIncentiveError, type SchemeRow } from './hooks';
import { EMPTY_FORM, SchemeFormFields, formToSpec, type FormState } from './scheme-form';

const col = createDataTableColumns<SchemeRow>();

/** Every incentive scheme: its kind and the version in force today. */
export function SchemesPage() {
  const t = useTranslations('incentives.schemes');
  const kindText = useTranslations('incentives.kind');
  const access = useIncentiveAccess();
  const list = trpc.incentives.schemes.list.useQuery(undefined, { retry: false });
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const columns = useMemo(
    () =>
      [
        col.accessor('name', {
          id: 'name',
          header: t('name'),
          meta: { label: t('name'), primary: true },
          cell: (info) => (
            <span className="flex flex-col" data-testid="scheme-row" data-id={info.row.original.id}>
              <span className="text-callout">{info.getValue()}</span>
              <span className="text-caption text-text-2">{info.row.original.code}</span>
            </span>
          ),
        }),
        col.accessor('kind', {
          id: 'kind',
          header: t('kind'),
          meta: { label: t('kind') },
          cell: (info) => kindText(info.getValue() as never),
        }),
        col.accessor((r) => r.inForceFrom ?? '', {
          id: 'inForce',
          header: t('inForce'),
          meta: { label: t('inForce') },
          cell: (info) =>
            info.row.original.inForceFrom ? (
              t('since', { date: dayText(info.row.original.inForceFrom) })
            ) : (
              <Badge tone="warning" icon={false}>
                {t('noVersion')}
              </Badge>
            ),
        }),
        col.accessor('pending', {
          id: 'pending',
          header: t('pending'),
          meta: { label: t('pending') },
          cell: (info) =>
            info.getValue() ? (
              <Badge tone="accent" icon={false}>
                {t('waiting')}
              </Badge>
            ) : (
              ''
            ),
        }),
      ] as DataTableColumn<SchemeRow>[],
    [t, kindText],
  );
  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: access.schemeManage ? (
            <Button
              variant="primary"
              leading={<Plus />}
              onClick={() => setCreating(true)}
              data-testid="new-scheme"
            >
              {t('new')}
            </Button>
          ) : undefined,
        }}
        above={list.isError ? <LoadError query={list} /> : undefined}
        table={
          list.isLoadingError ? null : !list.data ? (
            <Skeleton className="h-48" rounded="card" />
          ) : (
            <DataTable<SchemeRow>
              data={list.data}
              columns={columns}
              getRowId={(r) => r.id}
              label={t('title')}
              selectable={false}
              onRowOpen={(r) => router.push(`/staff/incentives/schemes/${r.id}`)}
              empty={
                <EmptyState
                  illustration="documents"
                  title={t('emptyTitle')}
                  description={t('emptyText')}
                />
              }
              renderMobileRow={(r) => (
                <div className="flex flex-col gap-1 py-1" data-testid="scheme-row" data-id={r.id}>
                  <span className="text-callout">{r.name}</span>
                  <span className="text-caption text-text-2">
                    {kindText(r.kind as never)} ·{' '}
                    {r.inForceFrom ? t('since', { date: dayText(r.inForceFrom) }) : t('noVersion')}
                  </span>
                </div>
              )}
            />
          )
        }
      />
      {access.schemeManage && <NewSchemeSheet open={creating} onClose={() => setCreating(false)} />}
    </>
  );
}

function NewSchemeSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('incentives.newScheme');
  const kindText = useTranslations('incentives.kind');
  const tc = useTranslations('incentives.common');
  const errorText = useIncentiveError();
  const utils = trpc.useUtils();
  const router = useRouter();
  const today = useOrgToday();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Kind>('target');
  const [from, setFrom] = useState<string | null>(today);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);
  const create = trpc.incentives.schemes.create.useMutation({
    onSuccess: (r) => {
      toast({ title: t('created'), tone: 'positive' });
      void utils.incentives.invalidate();
      void utils.approvals.invalidate();
      onClose();
      router.push(`/staff/incentives/schemes/${r.id}`);
    },
    onError: (e) => setError(errorText(e)),
  });
  const submit = () => {
    setError(null);
    const spec = formToSpec(kind, form);
    if (!spec || !from || !code.trim() || !name.trim()) {
      setError(tc('incomplete'));
      return;
    }
    create.mutate({ code: code.trim(), name: name.trim(), kind, effectiveFrom: from, spec });
  };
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
              onClick={submit}
              data-testid="scheme-submit"
            >
              {t('submit')}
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
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('code')} hint={t('codeHint')} required>
              <Input
                value={code}
                onChange={(e) => setCode(e.target.value.toLowerCase())}
                aria-label={t('code')}
                data-testid="scheme-code"
              />
            </Field>
            <Field label={t('name')} required>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                aria-label={t('name')}
                data-testid="scheme-name"
              />
            </Field>
            <Field label={t('kind')} required>
              <Select
                value={kind}
                onValueChange={(v) => setKind(v as Kind)}
                options={KINDS.map((k) => ({ value: k, label: kindText(k as never) }))}
                aria-label={t('kind')}
              />
            </Field>
            <Field label={t('from')} required>
              <DatePicker
                value={from}
                onValueChange={setFrom}
                today={today}
                clearable={false}
                aria-label={t('from')}
              />
            </Field>
          </div>
          <SchemeFormFields kind={kind} value={form} onChange={setForm} />
          {error && <Banner tone="negative" title={error} />}
        </form>
      </SheetContent>
    </Sheet>
  );
}
