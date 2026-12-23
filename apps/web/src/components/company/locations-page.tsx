'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  ConfirmDialog,
  DataTable,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  FirstRun,
  Input,
  Select,
  Sheet,
  SheetContent,
  Textarea,
  createDataTableColumns,
  formatDate,
  toast,
} from '@solarhr/ui';
import type { inferRouterInputs } from '@trpc/server';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import type { AppRouter } from '../../server/routers/_app';
import { LoadError } from '../load-error';
import { useCan, type RouterOutputs } from '../org/hooks';
import { PendingChanges } from './pending-changes';
import {
  CloseBlockersNote,
  CompanySectionNav,
  closeIsBlocked,
  NoApproverNotice,
  NoAccess,
  SentBanner,
  forbidden,
  useStateLabel,
  useStateOptions,
  useCompanyErrorText,
} from './shared';

type Location = RouterOutputs['org']['locations']['list'][number];
type PlaceKind = Location['kind'];
type Input = inferRouterInputs<AppRouter>['company']['locations']['propose'];
type UpdateInput = Extract<Input, { kind: 'update' }>;
type CreateInput = Extract<Input, { kind: 'create' }>;
const helper = createDataTableColumns<Location>();
const KINDS: PlaceKind[] = ['head_office', 'branch', 'project_site'];

interface Values {
  code: string;
  name: string;
  placeKind: PlaceKind;
  legalEntityId: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  stateCode: string;
  pincode: string;
  reason: string;
}

const empty: Values = {
  code: '',
  name: '',
  placeKind: 'branch',
  legalEntityId: '',
  addressLine1: '',
  addressLine2: '',
  city: '',
  stateCode: '',
  pincode: '',
  reason: '',
};

const fromLocation = (l: Location): Values => ({
  code: l.code,
  name: l.name,
  placeKind: l.kind,
  legalEntityId: l.legalEntityId,
  addressLine1: l.addressLine1 ?? '',
  addressLine2: l.addressLine2 ?? '',
  city: l.city,
  stateCode: l.stateCode,
  pincode: l.pincode ?? '',
  reason: '',
});

/** Settings › Locations: where people work (a Collection with a Form). The state drives professional tax and labour welfare fund. */
export function LocationsPage() {
  const t = useTranslations('company.locations');
  const tf = useTranslations('company.locations.form');
  const tc = useTranslations('company.common');
  const tt = useTranslations('company.entities.tables');
  const { can } = useCan();
  const errorText = useCompanyErrorText();
  const stateLabel = useStateLabel();
  const stateOptions = useStateOptions();
  const utils = trpc.useUtils();
  const list = trpc.org.locations.list.useQuery(undefined, { retry: false });
  const entities = trpc.org.entities.list.useQuery(undefined, { retry: false });
  const changes = trpc.company.locations.changes.useQuery(undefined, { retry: false });
  const waiting = useMemo(
    () => (changes.data ?? []).filter((c) => c.status === 'pending' || c.status === 'sent_back'),
    [changes.data],
  );
  const propose = trpc.company.locations.propose.useMutation();
  const [editing, setEditing] = useState<{ row: Location | null } | null>(null);
  const [values, setValues] = useState<Values>(empty);
  const [touched, setTouched] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeDate, setCloseDate] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const canManage = can('core.location.manage');
  const row = editing?.row ?? null;
  const detail = trpc.company.locations.get.useQuery(
    { id: row?.id ?? '00000000-0000-0000-0000-000000000000' },
    { enabled: Boolean(row), retry: false },
  );
  const closeCheck = trpc.company.locations.closeCheck.useQuery(
    {
      id: row?.id ?? '00000000-0000-0000-0000-000000000000',
      closedOn: closeDate ?? detail.data?.today ?? '2000-01-01',
    },
    { enabled: closing && Boolean(row) && Boolean(detail.data), retry: false },
  );

  const openEntities = (entities.data ?? []).filter((e) => !e.closedOn && e.active);
  const entityName = (id: string) => entities.data?.find((e) => e.id === id)?.legalName ?? '—';
  const pendingTargets = useMemo(
    () => new Set(waiting.map((c) => c.targetId).filter(Boolean)),
    [waiting],
  );

  useEffect(() => {
    if (editing) {
      setValues(
        editing.row
          ? fromLocation(editing.row)
          : { ...empty, legalEntityId: openEntities.length === 1 ? openEntities[0]!.id : '' },
      );
      setTouched(false);
      setFailure(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const columns = useMemo(
    () => [
      helper.accessor('code', {
        header: t('cols.code'),
        meta: { label: t('cols.code'), primary: true },
        enableHiding: false,
        cell: (c) => <span className="num">{c.getValue()}</span>,
      }),
      helper.accessor('name', { header: t('cols.name'), meta: { label: t('cols.name') } }),
      helper.accessor('kind', {
        header: t('cols.kind'),
        meta: { label: t('cols.kind') },
        cell: (c) => tc(`kind.${c.getValue()}`),
      }),
      helper.accessor('legalEntityId', {
        header: t('cols.entity'),
        meta: { label: t('cols.entity') },
        cell: (c) => entityName(c.getValue()),
      }),
      helper.accessor('stateCode', {
        header: t('cols.state'),
        meta: { label: t('cols.state') },
        cell: (c) => stateLabel(c.getValue()),
      }),
      helper.display({
        id: 'status',
        header: t('cols.status'),
        meta: { label: t('cols.status') },
        cell: (c) => {
          const r = c.row.original;
          if (r.closedOn)
            return <Badge tone="neutral">{tc('closed', { date: formatDate(r.closedOn) })}</Badge>;
          if (pendingTargets.has(r.id))
            return <Badge tone="warning">{tc('pendingApproval')}</Badge>;
          return <Badge tone="positive">{tc('active')}</Badge>;
        },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, tc, entities.data, pendingTargets, stateLabel],
  );

  if (forbidden(list.error)) {
    return (
      <>
        <CompanySectionNav />
        <NoAccess />
      </>
    );
  }

  const set = (key: keyof Values) => (value: string) => setValues((v) => ({ ...v, [key]: value }));
  const text = (key: keyof Values) => values[key].trim();
  const requiredKeys: (keyof Values)[] = row
    ? ['name', 'legalEntityId', 'city', 'stateCode']
    : ['code', 'name', 'legalEntityId', 'city', 'stateCode'];
  const missing = requiredKeys.some((k) => !text(k));
  const inUse = (detail.data?.dependents.length ?? 0) > 0;
  const pendingOnRow = row ? pendingTargets.has(row.id) : false;

  const textField = (key: keyof Values, label: string, hint?: string) => {
    const required = requiredKeys.includes(key);
    const error = touched && required && !text(key) ? tc('required') : undefined;
    return (
      <Field
        label={label}
        required={required}
        {...(required ? {} : { optionalLabel: tc('optional') })}
        {...(hint ? { hint } : {})}
        {...(error ? { error } : {})}
      >
        <Input
          value={values[key]}
          disabled={key === 'code' && Boolean(row)}
          onChange={(e) => set(key)(e.target.value)}
        />
      </Field>
    );
  };

  const submit = async () => {
    setTouched(true);
    setFailure(null);
    if (missing) return;
    try {
      if (row) {
        const update: UpdateInput = { kind: 'update', locationId: row.id };
        const differs = (key: keyof Values, before: string | null | undefined) =>
          values[key].trim() !== (before ?? '');
        if (differs('name', row.name)) update.name = text('name');
        if (differs('placeKind', row.kind)) update.placeKind = values.placeKind;
        if (differs('legalEntityId', row.legalEntityId))
          update.legalEntityId = values.legalEntityId;
        if (differs('addressLine1', row.addressLine1))
          update.addressLine1 = text('addressLine1') || null;
        if (differs('addressLine2', row.addressLine2))
          update.addressLine2 = text('addressLine2') || null;
        if (differs('city', row.city)) update.city = text('city');
        if (differs('stateCode', row.stateCode)) update.stateCode = text('stateCode');
        if (differs('pincode', row.pincode)) update.pincode = text('pincode') || null;
        if (text('reason')) update.reason = text('reason');
        await propose.mutateAsync(update);
      } else {
        const create: CreateInput = {
          kind: 'create',
          code: text('code'),
          name: text('name'),
          placeKind: values.placeKind,
          legalEntityId: values.legalEntityId,
          city: text('city'),
          stateCode: text('stateCode'),
        };
        if (text('addressLine1')) create.addressLine1 = text('addressLine1');
        if (text('addressLine2')) create.addressLine2 = text('addressLine2');
        if (text('pincode')) create.pincode = text('pincode');
        if (text('reason')) create.reason = text('reason');
        await propose.mutateAsync(create);
      }
      toast({ title: tc('sentTitle'), tone: 'positive' });
      setEditing(null);
      setSent(true);
      void utils.company.invalidate();
    } catch (e) {
      setFailure(errorText(e));
    }
  };

  const sendClose = () =>
    row &&
    propose.mutate(
      { kind: 'close', locationId: row.id, closedOn: closeDate ?? detail.data?.today ?? '' },
      {
        onSuccess: () => {
          setClosing(false);
          setEditing(null);
          setSent(true);
          void utils.company.invalidate();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );
  const sendRemove = () =>
    row &&
    propose.mutate(
      { kind: 'delete', locationId: row.id },
      {
        onSuccess: () => {
          setRemoving(false);
          setEditing(null);
          setSent(true);
          void utils.company.invalidate();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );

  const newButton =
    canManage && openEntities.length > 0 ? (
      <Button variant="primary" leading={<Plus />} onClick={() => setEditing({ row: null })}>
        {t('new')}
      </Button>
    ) : undefined;
  const noEntities = !entities.isLoading && openEntities.length === 0;

  return (
    <>
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          ...(newButton ? { actions: newButton } : {}),
        }}
        above={
          <>
            <CompanySectionNav />
            {sent && <SentBanner onDismiss={() => setSent(false)} />}
            {canManage && <NoApproverNotice />}
            {noEntities && canManage && <Banner tone="info" title={t('needEntity')} />}
            <PendingChanges
              changes={changes.data ?? []}
              onDecided={() => {
                void utils.company.invalidate();
                void utils.org.locations.invalidate();
              }}
            />
            {Boolean(list.error) && (
              <LoadError query={{ refetch: list.refetch }} title={tc('loadFailed')}>
                {errorText(list.error)}
              </LoadError>
            )}
          </>
        }
        table={
          list.error && !list.data ? null : !list.isLoading && (list.data ?? []).length === 0 ? (
            <FirstRun
              illustration="org"
              title={t('emptyTitle')}
              description={t('emptyBody')}
              {...(newButton ? { action: newButton } : {})}
            />
          ) : (
            <DataTable
              label={t('title')}
              data={list.data ?? []}
              columns={columns}
              getRowId={(r) => r.id}
              loading={list.isLoading}
              selectable={false}
              searchPlaceholder={t('search')}
              onRowOpen={(r) => setEditing({ row: r })}
            />
          )
        }
      />
      <Sheet open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent
          width="lg"
          title={row ? tf('editTitle') : tf('newTitle')}
          footer={
            <>
              <Button onClick={() => setEditing(null)}>{tc('cancel')}</Button>
              {canManage && !row?.closedOn && (
                <Button
                  variant="primary"
                  type="submit"
                  form="location-form"
                  loading={propose.isPending}
                  disabled={pendingOnRow}
                >
                  {tf('submit')}
                </Button>
              )}
            </>
          }
        >
          <form
            id="location-form"
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {textField('code', tf('code'), tf('codeHint'))}
            {textField('name', tf('name'))}
            <Field label={tf('kind')} required>
              <Select
                options={KINDS.map((k) => ({ value: k, label: tc(`kind.${k}`) }))}
                value={values.placeKind}
                onValueChange={(v) => set('placeKind')(v)}
              />
            </Field>
            <Field
              label={tf('entity')}
              required
              {...(inUse ? { hint: tf('entityLocked') } : {})}
              {...(touched && !values.legalEntityId ? { error: tc('required') } : {})}
            >
              <Select
                options={(row ? (entities.data ?? []) : openEntities).map((e) => ({
                  value: e.id,
                  label: `${e.code} · ${e.legalName}`,
                }))}
                value={values.legalEntityId}
                placeholder={tf('entityPlaceholder')}
                disabled={inUse}
                onValueChange={set('legalEntityId')}
              />
            </Field>
            {textField('addressLine1', tf('line1'))}
            {textField('addressLine2', tf('line2'))}
            {textField('city', tf('city'))}
            <Field
              label={tf('state')}
              required
              hint={tf('stateHint')}
              {...(touched && !values.stateCode ? { error: tc('required') } : {})}
            >
              <Select
                options={stateOptions}
                value={values.stateCode}
                placeholder={tf('statePlaceholder')}
                onValueChange={set('stateCode')}
              />
            </Field>
            {textField('pincode', tf('pincode'))}
            <Field label={tf('reason')} optionalLabel={tc('optional')}>
              <Textarea value={values.reason} onChange={(e) => set('reason')(e.target.value)} />
            </Field>
            {row && detail.data && (
              <section className="flex flex-col gap-2 rounded-card border border-border p-3">
                <h3 className="text-headline">{t('use.title')}</h3>
                <p className="text-callout text-text-2">{inUse ? t('use.some') : t('use.none')}</p>
                {detail.data.dependents.length > 0 && (
                  <ul className="flex flex-col gap-1 text-callout">
                    {detail.data.dependents.map((d) => (
                      <li key={d.table} className="flex justify-between gap-2">
                        <span>{tt.has(d.table as never) ? tt(d.table as never) : tt('other')}</span>
                        <span className="num">{d.count}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {canManage && !row.closedOn && (
                  <div className="mt-1 flex flex-wrap gap-2">
                    <Button onClick={() => setClosing(true)} disabled={pendingOnRow}>
                      {t('closeAction')}
                    </Button>
                    {!inUse && (
                      <Button
                        variant="destructive"
                        onClick={() => setRemoving(true)}
                        disabled={pendingOnRow}
                      >
                        {t('removeAction')}
                      </Button>
                    )}
                  </div>
                )}
              </section>
            )}
            {failure && <Banner tone="negative" title={failure} />}
          </form>
        </SheetContent>
      </Sheet>

      <Dialog open={closing} onOpenChange={setClosing}>
        <DialogContent
          title={t('closeTitle')}
          description={t('closeBody')}
          size="sm"
          footer={
            <>
              <Button onClick={() => setClosing(false)}>{tc('cancel')}</Button>
              <Button
                variant="primary"
                loading={propose.isPending}
                disabled={closeIsBlocked(closeCheck.data, closeDate ?? detail.data?.today ?? '')}
                onClick={sendClose}
              >
                {tf('submit')}
              </Button>
            </>
          }
        >
          {detail.data && (
            <Field label={t('closeDate')} required>
              <DatePicker
                value={closeDate ?? detail.data.today}
                onValueChange={setCloseDate}
                max={detail.data.today}
                today={detail.data.today}
                clearable={false}
              />
            </Field>
          )}
          <CloseBlockersNote
            check={closeCheck.data}
            closedOn={closeDate ?? detail.data?.today ?? ''}
          />
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={t('removeTitle')}
        description={t('removeBody')}
        confirmLabel={t('removeConfirm')}
        destructive
        onConfirm={sendRemove}
      />
    </>
  );
}
