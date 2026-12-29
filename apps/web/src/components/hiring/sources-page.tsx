'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DatePicker,
  DataTable,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  Select,
  Sheet,
  SheetContent,
  Skeleton,
  Switch,
  TabPanel,
  Tabs,
  Textarea,
  createDataTableColumns,
  formatDate,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useEscapeClose } from '../org-chart/use-escape';
import { useCan, useHiringErrorText, type RouterOutputs } from './hooks';
import { NoAccess } from './no-access';
import { HiringSectionNav } from './section-nav';
import { LoadError } from '../load-error';

type Agency = RouterOutputs['hiring']['sources']['agencies']['list'][number];
type Referral = RouterOutputs['hiring']['sources']['referrals']['list'][number];

/** Hiring → Sources and agencies: where candidates come from, agency terms and referral rewards. */
export function SourcesPage() {
  const t = useTranslations('hiring.sources');
  const types = trpc.hiring.sources.types.useQuery(undefined, { retry: false });
  if (types.isError && types.error.data?.code === 'FORBIDDEN') {
    return (
      <Page>
        <PageHeader title={t('title')} tabs={<HiringSectionNav inHeader />} />
        <NoAccess />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<HiringSectionNav inHeader />}
      />
      <Tabs
        aria-label={t('title')}
        variant="segmented"
        items={[
          { value: 'agencies', label: t('tabs.agencies') },
          { value: 'types', label: t('tabs.types') },
          { value: 'referrals', label: t('tabs.referrals') },
        ]}
        defaultValue="agencies"
      >
        <TabPanel value="agencies">
          <Agencies />
        </TabPanel>
        <TabPanel value="types">
          <SourceTypes />
        </TabPanel>
        <TabPanel value="referrals">
          <Referrals />
        </TabPanel>
      </Tabs>
    </Page>
  );
}

// ── agencies ─────────────────────────────────────────────────────────────────────────────────────

function Agencies() {
  const t = useTranslations('hiring.sources.agencies');
  const { can } = useCan();
  const list = trpc.hiring.sources.agencies.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<{ agency: Agency | null } | null>(null);
  const canManage = can('recruitment.source.manage');
  const columns = useMemo(() => {
    const h = createDataTableColumns<Agency>();
    return [
      h.accessor('name', {
        header: t('cols.name'),
        meta: { label: t('cols.name'), primary: true },
        enableHiding: false,
      }),
      h.accessor((a) => a.contactName ?? '', {
        id: 'contact',
        header: t('cols.contact'),
        cell: (c) => c.getValue() || '—',
        meta: { label: t('cols.contact') },
      }),
      h.accessor((a) => a.feeTerms ?? '', {
        id: 'terms',
        header: t('cols.fee'),
        cell: (c) => {
          const a = c.row.original;
          const figure =
            a.feePercent != null
              ? `${a.feePercent}%`
              : a.feeFixedPaise != null
                ? formatMoney(BigInt(a.feeFixedPaise))
                : null;
          return (
            <span className="block max-w-80 truncate">
              {figure && <span className="num font-medium">{figure}</span>}
              {figure && a.feeTerms ? ' · ' : ''}
              <span className="text-text-2">{a.feeTerms ?? (figure ? '' : '—')}</span>
            </span>
          );
        },
        meta: { label: t('cols.fee') },
      }),
      h.accessor((a) => a.agreementTo ?? '', {
        id: 'agreement',
        header: t('cols.agreement'),
        cell: (c) => {
          const a = c.row.original;
          return a.agreementFrom || a.agreementTo ? (
            <span className="num">
              {a.agreementFrom ? formatDate(a.agreementFrom) : '…'} –{' '}
              {a.agreementTo ? formatDate(a.agreementTo) : '…'}
            </span>
          ) : (
            '—'
          );
        },
        meta: { label: t('cols.agreement') },
      }),
      h.accessor('active', {
        header: t('cols.status'),
        cell: (c) => (
          <Badge tone={c.getValue() ? 'positive' : 'neutral'}>
            {c.getValue() ? t('active') : t('inactive')}
          </Badge>
        ),
        meta: { label: t('cols.status'), width: '110px' },
      }),
    ];
  }, [t]);

  return (
    <>
      <div className="mb-4 flex justify-end">
        {canManage && (
          <Button variant="primary" leading={<Plus />} onClick={() => setEditing({ agency: null })}>
            {t('new')}
          </Button>
        )}
      </div>
      {list.isError && !list.isLoadingError && <LoadError query={list} />}
      {list.isLoadingError ? (
        <LoadError query={list} />
      ) : !list.isLoading && (list.data?.length ?? 0) === 0 ? (
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <DataTable
          label={t('title')}
          data={list.data ?? []}
          columns={columns}
          getRowId={(a) => a.id}
          loading={list.isLoading}
          searchPlaceholder={t('search')}
          selectable={false}
          onRowOpen={(a) => setEditing({ agency: a })}
          renderMobileRow={(a) => (
            <span className="block min-w-0">
              <span className="block truncate text-body font-medium">{a.name}</span>
              <span className="block truncate text-callout text-text-2">{a.feeTerms ?? '—'}</span>
            </span>
          )}
        />
      )}
      <AgencySheet editing={editing} canManage={canManage} onClose={() => setEditing(null)} />
    </>
  );
}

function AgencySheet({
  editing,
  canManage,
  onClose,
}: {
  editing: { agency: Agency | null } | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const t = useTranslations('hiring.sources.agencies');
  const errorText = useHiringErrorText();
  const utils = trpc.useUtils();
  useEscapeClose(editing !== null, onClose);
  const agency = editing?.agency ?? null;
  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [feeTerms, setFeeTerms] = useState('');
  const [feeMode, setFeeMode] = useState<'none' | 'percent' | 'fixed'>('none');
  const [percent, setPercent] = useState('');
  const [fixed, setFixed] = useState<bigint | null>(null);
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState<string | null>(null);
  const [active, setActive] = useState(true);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!editing) return;
    setTouched(false);
    setName(agency?.name ?? '');
    setContactName(agency?.contactName ?? '');
    setContactEmail(agency?.contactEmail ?? '');
    setContactPhone(agency?.contactPhone ?? '');
    setFeeTerms(agency?.feeTerms ?? '');
    setFeeMode(
      agency?.feePercent != null ? 'percent' : agency?.feeFixedPaise != null ? 'fixed' : 'none',
    );
    setPercent(agency?.feePercent?.toString() ?? '');
    setFixed(agency?.feeFixedPaise != null ? BigInt(agency.feeFixedPaise) : null);
    setFrom(agency?.agreementFrom ?? null);
    setTo(agency?.agreementTo ?? null);
    setActive(agency?.active ?? true);
  }, [editing, agency]);

  const onError = (error: unknown) => toast({ title: errorText(error), tone: 'negative' });
  const done = () => {
    toast({ title: t('saved'), tone: 'positive' });
    void utils.hiring.sources.invalidate();
    onClose();
  };
  const create = trpc.hiring.sources.agencies.create.useMutation({ onSuccess: done, onError });
  const update = trpc.hiring.sources.agencies.update.useMutation({ onSuccess: done, onError });

  const badDates = Boolean(from && to && to < from);
  const invalid = name.trim().length < 2 || badDates;
  const submit = () => {
    setTouched(true);
    if (invalid) return;
    const input = {
      name: name.trim(),
      contactName: contactName.trim() || null,
      contactEmail: contactEmail.trim() || null,
      contactPhone: contactPhone.trim() || null,
      feeTerms: feeTerms.trim() || null,
      feePercent: feeMode === 'percent' && percent.trim() ? Number(percent) : null,
      feeFixedPaise: feeMode === 'fixed' && fixed !== null ? fixed.toString() : null,
      agreementFrom: from,
      agreementTo: to,
      active,
    };
    if (agency) update.mutate({ id: agency.id, agency: input });
    else create.mutate(input);
  };

  return (
    <Sheet open={editing !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        title={agency ? agency.name : t('newTitle')}
        description={t('formBody')}
        footer={
          <>
            <Button onClick={onClose}>{t('close')}</Button>
            {canManage && (
              <Button
                variant="primary"
                loading={create.isPending || update.isPending}
                onClick={submit}
                data-testid="agency-save"
              >
                {t('save')}
              </Button>
            )}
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
          <Field
            label={t('name')}
            required
            {...(touched && name.trim().length < 2 ? { error: t('required') } : {})}
          >
            <Input
              value={name}
              disabled={!canManage}
              onChange={(e) => setName(e.target.value)}
              maxLength={120}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('contactName')} optionalLabel={t('optional')}>
              <Input
                value={contactName}
                disabled={!canManage}
                onChange={(e) => setContactName(e.target.value)}
              />
            </Field>
            <Field label={t('contactPhone')} optionalLabel={t('optional')}>
              <Input
                type="tel"
                value={contactPhone}
                disabled={!canManage}
                onChange={(e) => setContactPhone(e.target.value)}
              />
            </Field>
            <Field
              label={t('contactEmail')}
              optionalLabel={t('optional')}
              className="sm:col-span-2"
            >
              <Input
                type="email"
                value={contactEmail}
                disabled={!canManage}
                onChange={(e) => setContactEmail(e.target.value)}
              />
            </Field>
          </div>
          <Field label={t('feeTerms')} hint={t('feeTermsHint')} optionalLabel={t('optional')}>
            <Textarea
              value={feeTerms}
              disabled={!canManage}
              onChange={(e) => setFeeTerms(e.target.value)}
              rows={3}
              maxLength={1000}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('feeMode')}>
              <Select
                value={feeMode}
                disabled={!canManage}
                onValueChange={(v) => setFeeMode(v as 'none' | 'percent' | 'fixed')}
                options={[
                  { value: 'none', label: t('feeModes.none') },
                  { value: 'percent', label: t('feeModes.percent') },
                  { value: 'fixed', label: t('feeModes.fixed') },
                ]}
              />
            </Field>
            {feeMode === 'percent' && (
              <Field label={t('feePercent')}>
                <Input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  step={0.01}
                  value={percent}
                  disabled={!canManage}
                  onChange={(e) => setPercent(e.target.value)}
                  trailing="%"
                />
              </Field>
            )}
            {feeMode === 'fixed' && (
              <Field label={t('feeFixed')}>
                <MoneyInput
                  value={fixed}
                  onValueChange={setFixed}
                  disabled={!canManage}
                  aria-label={t('feeFixed')}
                />
              </Field>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('agreementFrom')} optionalLabel={t('optional')}>
              <DatePicker value={from} disabled={!canManage} onValueChange={setFrom} />
            </Field>
            <Field
              label={t('agreementTo')}
              optionalLabel={t('optional')}
              {...(touched && badDates ? { error: t('datesOrder') } : {})}
            >
              <DatePicker value={to} disabled={!canManage} onValueChange={setTo} />
            </Field>
          </div>
          {canManage && (
            <Switch checked={active} onCheckedChange={setActive} label={t('activeLabel')} />
          )}
        </form>
      </SheetContent>
    </Sheet>
  );
}

// ── source types ─────────────────────────────────────────────────────────────────────────────────

function SourceTypes() {
  const t = useTranslations('hiring.sources.types');
  const errorText = useHiringErrorText();
  const { can } = useCan();
  const utils = trpc.useUtils();
  const list = trpc.hiring.sources.types.useQuery(undefined, { retry: false });
  const toggle = trpc.hiring.sources.setTypeActive.useMutation({
    onSuccess: () => void utils.hiring.sources.types.invalidate(),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <section className="max-w-3xl">
      <p className="mb-3 text-callout text-text-2">{t('body')}</p>
      {list.isError && <LoadError query={list} />}
      {list.isLoading ? (
        <Skeleton className="h-40" />
      ) : list.isLoadingError ? null : (
        <ul className="flex flex-col divide-y divide-border" aria-label={t('title')}>
          {(list.data ?? []).map((type) => (
            <li key={type.id} className="flex items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{type.name}</span>
                <span className="block text-callout text-text-2">
                  {t(`hints.${type.key as 'career_page'}`)}
                </span>
              </span>
              <Switch
                checked={type.active}
                disabled={!can('recruitment.source.manage') || type.key === 'career_page'}
                onCheckedChange={(active) => toggle.mutate({ id: type.id, active })}
                label={t('activeLabel', { name: type.name })}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// ── referrals ────────────────────────────────────────────────────────────────────────────────────

const REWARD_STATES = ['eligible', 'due', 'paid', 'not_applicable'] as const;

function Referrals() {
  const t = useTranslations('hiring.sources.referrals');
  const { can } = useCan();
  const list = trpc.hiring.sources.referrals.list.useQuery(undefined, { retry: false });
  const [editing, setEditing] = useState<Referral | null>(null);
  const columns = useMemo(() => {
    const h = createDataTableColumns<Referral>();
    return [
      h.accessor('referrerName', {
        header: t('cols.referrer'),
        meta: { label: t('cols.referrer'), primary: true },
        enableHiding: false,
      }),
      h.accessor('applicantName', {
        header: t('cols.applicant'),
        meta: { label: t('cols.applicant') },
      }),
      h.accessor('openingTitle', { header: t('cols.opening'), meta: { label: t('cols.opening') } }),
      h.accessor('rewardState', {
        header: t('cols.reward'),
        cell: (c) => (
          <Badge
            tone={
              c.getValue() === 'paid' ? 'positive' : c.getValue() === 'due' ? 'warning' : 'neutral'
            }
          >
            {t(`states.${c.getValue()}`)}
          </Badge>
        ),
        meta: { label: t('cols.reward'), width: '140px' },
      }),
      h.accessor((r) => r.dueOn ?? r.paidOn ?? r.eligibleOn ?? '', {
        id: 'date',
        header: t('cols.date'),
        cell: (c) => (c.getValue() ? <span className="num">{formatDate(c.getValue())}</span> : '—'),
        meta: { label: t('cols.date') },
      }),
    ];
  }, [t]);
  return (
    <>
      <Banner tone="info" title={t('noteTitle')} className="mb-4">
        {t('note')}
      </Banner>
      {list.isError && !list.isLoadingError && <LoadError query={list} />}
      {list.isLoadingError ? (
        <LoadError query={list} />
      ) : !list.isLoading && (list.data?.length ?? 0) === 0 ? (
        <Card>
          <EmptyState illustration="inbox" title={t('emptyTitle')} description={t('emptyBody')} />
        </Card>
      ) : (
        <DataTable
          label={t('title')}
          data={list.data ?? []}
          columns={columns}
          getRowId={(r) => r.applicationId}
          loading={list.isLoading}
          searchPlaceholder={t('search')}
          selectable={false}
          {...(can('recruitment.source.manage')
            ? { onRowOpen: (r: Referral) => setEditing(r) }
            : {})}
          renderMobileRow={(r) => (
            <span className="block min-w-0">
              <span className="block truncate text-body font-medium">{r.referrerName}</span>
              <span className="block truncate text-callout text-text-2">
                {r.applicantName} · {t(`states.${r.rewardState}`)}
              </span>
            </span>
          )}
        />
      )}
      <RewardDialog referral={editing} onClose={() => setEditing(null)} />
    </>
  );
}

function RewardDialog({ referral, onClose }: { referral: Referral | null; onClose: () => void }) {
  const t = useTranslations('hiring.sources.referrals');
  const errorText = useHiringErrorText();
  const utils = trpc.useUtils();
  const [state, setState] = useState<(typeof REWARD_STATES)[number]>('eligible');
  const [due, setDue] = useState<string | null>(null);
  const [paid, setPaid] = useState<string | null>(null);
  useEffect(() => {
    if (!referral) return;
    setState(referral.rewardState);
    setDue(referral.dueOn);
    setPaid(referral.paidOn);
  }, [referral]);
  const update = trpc.hiring.sources.referrals.updateReward.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.hiring.sources.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open={referral !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={t('dialogTitle', { name: referral?.referrerName ?? '' })}
        description={t('dialogBody', { applicant: referral?.applicantName ?? '' })}
        size="sm"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              loading={update.isPending}
              disabled={state === 'paid' && !paid}
              onClick={() =>
                referral &&
                update.mutate({
                  applicationId: referral.applicationId,
                  rewardState: state,
                  eligibleOn: referral.eligibleOn,
                  dueOn: due,
                  paidOn: state === 'paid' ? paid : null,
                })
              }
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('cols.reward')}>
            <Select
              value={state}
              onValueChange={(v) => setState(v as (typeof REWARD_STATES)[number])}
              options={REWARD_STATES.map((s) => ({ value: s, label: t(`states.${s}`) }))}
            />
          </Field>
          <Field label={t('dueOn')} optionalLabel={t('optional')}>
            <DatePicker value={due} onValueChange={setDue} />
          </Field>
          {state === 'paid' && (
            <Field label={t('paidOn')} required>
              <DatePicker value={paid} onValueChange={setPaid} />
            </Field>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
