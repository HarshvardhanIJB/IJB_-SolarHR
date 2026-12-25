'use client';

import {
  Badge,
  Banner,
  Button,
  Combobox,
  DataTable,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  FirstRun,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  TabPanel,
  Tabs,
  Textarea,
  createDataTableColumns,
  toast,
} from '@solarhr/ui';
import { parseDays } from '@solarhr/module-leave/client';
import { Scale } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { trpc } from '../../trpc/client';
import { useDecidable, DecisionButtons } from './decision';
import {
  STATUS_TONE,
  formatDay,
  toDays,
  useAccess,
  useErrorText,
  type AdjustmentRow,
  type Overview,
} from './hooks';
import { LeaveSectionNav } from './section-nav';
import { LoadError } from '../load-error';

type OverviewRow = Overview['rows'][number];

/** Balances of everyone in scope, manual adjustments (decided by approval) and the policy beside the statutory minimum. */
export function BalancesPage() {
  const t = useTranslations('leave.balances');
  const access = useAccess();
  const [tab, setTab] = useState('balances');
  const tabs = [
    ...(access.balancesWide ? [{ value: 'balances', label: t('tabs.balances') }] : []),
    ...(access.adjustments ? [{ value: 'adjustments', label: t('tabs.adjustments') }] : []),
    ...(access.policy ? [{ value: 'policy', label: t('tabs.policy') }] : []),
  ];
  const current = tabs.some((x) => x.value === tab) ? tab : (tabs[0]?.value ?? 'balances');
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <LeaveSectionNav />
      <Tabs items={tabs} value={current} onValueChange={setTab} aria-label={t('title')}>
        <TabPanel value="balances">
          <OverviewTab />
        </TabPanel>
        <TabPanel value="adjustments">
          <AdjustmentsTab />
        </TabPanel>
        <TabPanel value="policy">
          <PolicyTab />
        </TabPanel>
      </Tabs>
    </Page>
  );
}

function OverviewTab() {
  const t = useTranslations('leave.balances');
  const errorText = useErrorText();
  const overview = trpc.leave.balances.overview.useQuery(undefined, { retry: false });
  const data = overview.data;
  const columns = useMemo(() => {
    const helper = createDataTableColumns<OverviewRow>();
    return [
      helper.accessor('personName', { header: t('person'), meta: { label: t('person') } }),
      ...(data?.types ?? []).map((type) =>
        helper.display({
          id: type.id,
          header: type.name,
          cell: (c) => <span className="num">{toDays(c.row.original.balances[type.id] ?? 0)}</span>,
          meta: {
            label: type.name,
            exportValue: (r) => String(toDays((r as OverviewRow).balances[type.id] ?? 0)),
          },
        }),
      ),
    ];
  }, [data?.types, t]);
  if (overview.isLoading) return <Skeleton className="mt-6 h-48 w-full" />;
  return (
    <div className="mt-6 flex flex-col gap-4">
      {overview.isError && <LoadError query={overview} title={errorText(overview.error)} />}
      {overview.isLoadingError ? null : data && data.rows.length === 0 ? (
        <FirstRun illustration="people" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <DataTable
          label={t('tabs.balances')}
          data={data?.rows ?? []}
          columns={columns}
          getRowId={(r) => r.personId}
          selectable={false}
          searchPlaceholder={t('search')}
          renderMobileRow={(r) => (
            <span className="flex flex-col gap-1">
              <span className="text-body font-medium">{r.personName}</span>
              <span className="text-callout text-text-2">
                {(data?.types ?? [])
                  .filter((x) => (r.balances[x.id] ?? 0) !== 0)
                  .map((x) => `${x.code} ${toDays(r.balances[x.id] ?? 0)}`)
                  .join(' · ')}
              </span>
            </span>
          )}
        />
      )}
    </div>
  );
}

function AdjustmentsTab() {
  const t = useTranslations('leave.balances.adjust');
  const locale = useLocale();
  const tr = useTranslations('leave.request.states');
  const td = useTranslations('leave.decision');
  const errorText = useErrorText();
  const access = useAccess();
  const list = trpc.leave.adjustments.list.useQuery({}, { retry: false });
  const decidable = useDecidable('leave.adjustment');
  const [asking, setAsking] = useState(false);
  const helper = createDataTableColumns<AdjustmentRow>();
  const columns = useMemo(
    () => [
      helper.accessor('personName', { header: t('person'), meta: { label: t('person') } }),
      helper.accessor('typeName', { header: t('type'), meta: { label: t('type') } }),
      helper.accessor('milliDays', {
        header: t('days'),
        cell: (c) => (
          <span className="num">
            {c.getValue() > 0 ? '+' : ''}
            {toDays(c.getValue())}
          </span>
        ),
        meta: {
          label: t('days'),
          exportValue: (r) => String(toDays((r as AdjustmentRow).milliDays)),
        },
      }),
      helper.accessor('reason', {
        header: t('reason'),
        enableSorting: false,
        cell: (c) => {
          const from = c.row.original.leaveYearFrom;
          return (
            <span className="flex max-w-80 flex-col">
              <span className="line-clamp-2">{c.getValue()}</span>
              {from && (
                <span className="text-text-2">
                  {t('forYear', { date: formatDay(from, locale, 'full') })}
                </span>
              )}
            </span>
          );
        },
        meta: { label: t('reason') },
      }),
      helper.accessor('status', {
        header: t('status'),
        cell: (c) => (
          <Badge tone={STATUS_TONE[c.getValue() as keyof typeof STATUS_TONE]}>
            {tr(c.getValue() as 'pending')}
          </Badge>
        ),
        meta: {
          label: t('status'),
          exportValue: (r) => tr((r as AdjustmentRow).status as 'pending'),
        },
      }),
      helper.display({
        id: 'decide',
        header: t('actions'),
        enableSorting: false,
        cell: (c) => {
          const r = c.row.original;
          return r.status === 'pending' &&
            r.approvalRequestId &&
            decidable.has(r.approvalRequestId) ? (
            <DecisionButtons
              requestId={r.approvalRequestId}
              subject={`${r.personName}, ${t('title')}`}
              onDone={() => void list.refetch()}
            />
          ) : null;
        },
        meta: { label: t('actions') },
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, tr, locale, decidable, list.refetch],
  );
  void td;
  return (
    <div className="mt-6 flex flex-col gap-4">
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      <div className="flex justify-end">
        {access.adjustmentRequest && (
          <Button
            variant="primary"
            leading={<Scale />}
            onClick={() => setAsking(true)}
            data-testid="new-adjustment"
          >
            {t('new')}
          </Button>
        )}
      </div>
      {list.isLoadingError ? null : !list.isLoading && (list.data ?? []).length === 0 ? (
        <FirstRun illustration="done" title={t('emptyTitle')} description={t('emptyText')} />
      ) : (
        <DataTable
          label={t('title')}
          data={list.data ?? []}
          columns={columns}
          getRowId={(r) => r.id}
          loading={list.isLoading}
          selectable={false}
          searchPlaceholder={t('search')}
          renderMobileRow={(r) => (
            <span className="flex items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{r.personName}</span>
                <span className="block truncate text-callout text-text-2">
                  {r.typeName} · {r.milliDays > 0 ? '+' : ''}
                  {toDays(r.milliDays)}
                </span>
              </span>
              <Badge tone={STATUS_TONE[r.status as keyof typeof STATUS_TONE]}>
                {tr(r.status as 'pending')}
              </Badge>
            </span>
          )}
        />
      )}
      {asking && <AdjustmentDialog onClose={() => setAsking(false)} />}
    </div>
  );
}

function AdjustmentDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations('leave.balances.adjust');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const names = trpc.people.directory.names.useQuery(undefined, { retry: false });
  const types = trpc.leave.types.list.useQuery({}, { retry: false });
  const request = trpc.leave.adjustments.request.useMutation();
  const [personId, setPersonId] = useState<string | null>(null);
  const [typeId, setTypeId] = useState('');
  const [days, setDays] = useState('');
  const [leaveYear, setLeaveYear] = useState<'current' | 'previous'>('current');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const milli = parseDays(days);
  const options = (types.data ?? []).filter((x) => x.category !== 'unpaid');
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
              loading={request.isPending}
              disabled={
                !personId || !typeId || milli === null || milli === 0 || reason.trim().length < 5
              }
              onClick={async () => {
                setFailure(null);
                try {
                  await request.mutateAsync({
                    personId: personId!,
                    leaveTypeId: typeId,
                    milliDays: milli!,
                    reason,
                    leaveYear,
                  });
                  await Promise.all([utils.leave.invalidate(), utils.approvals.invalidate()]);
                  toast({ tone: 'positive', title: t('sent') });
                  onClose();
                } catch (error) {
                  setFailure(errorText(error));
                }
              }}
              data-testid="send-adjustment"
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('person')}>
            <Combobox
              aria-label={t('person')}
              value={personId}
              onValueChange={setPersonId}
              options={(names.data ?? []).map((p) => ({
                value: p.personId,
                label: p.fullName,
                hint: p.title ?? '',
              }))}
              placeholder={t('pickPerson')}
              searchPlaceholder={t('searchPerson')}
              emptyText={t('noPerson')}
            />
          </Field>
          <Field label={t('type')}>
            <Select
              aria-label={t('type')}
              value={typeId}
              onValueChange={setTypeId}
              placeholder={t('pickType')}
              options={options.map((x) => ({ value: x.id, label: x.name }))}
            />
          </Field>
          <Field label={t('leaveYear')} hint={t('leaveYearHint')}>
            <Select
              aria-label={t('leaveYear')}
              value={leaveYear}
              onValueChange={(v) => setLeaveYear(v as 'current' | 'previous')}
              options={[
                { value: 'current', label: t('yearCurrent') },
                { value: 'previous', label: t('yearPrevious') },
              ]}
            />
          </Field>
          <Field label={t('days')} hint={t('daysHint')}>
            <Input inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
          <Field label={t('reason')} required>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={500}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PolicyTab() {
  const t = useTranslations('leave.balances.policy');
  const access = useAccess();
  const locale = useLocale();
  const errorText = useErrorText();
  const policy = trpc.leave.policy.get.useQuery(undefined, { retry: false });
  const [field, setField] = useState('annual_days');
  const data = policy.data;
  const matrix = data?.matrix;
  if (policy.isLoading) return <Skeleton className="mt-6 h-48 w-full" />;
  const chosen = matrix?.fields.find((f) => f.name === field) ?? matrix?.fields[0];
  return (
    <div className="mt-6 flex flex-col gap-4">
      {policy.isError && <LoadError query={policy} title={errorText(policy.error)} />}
      {/* Hidden only when there is nothing to show; a policy already on screen stays when a refresh fails. */}
      {policy.isLoadingError ? null : !matrix ? (
        <FirstRun illustration="documents" title={t('noneTitle')} description={t('noneText')} />
      ) : (
        <>
          <p className="text-callout text-text-2">
            {t('version', {
              id: matrix.versionId,
              date: formatDay(matrix.effectiveFrom, locale, 'full'),
            })}
            {' · '}
            {matrix.verified ? t('verified') : t('unverified')}
            {access.rules && (
              <>
                {' · '}
                <Link className="text-accent underline" href="/staff/settings/rules/leave_policy">
                  {t('edit')}
                </Link>
              </>
            )}
          </p>
          {(data?.shortfalls ?? []).length > 0 && (
            <div className="flex flex-col gap-2" data-testid="shortfalls">
              {(data?.shortfalls ?? []).map((f) => (
                <Banner
                  key={`${f.gradeCode}-${f.typeCode}-${f.stateCode}`}
                  tone="warning"
                  title={t('shortfall', {
                    grade: f.gradeCode,
                    type: f.typeCode,
                    state: f.stateCode,
                    policy: toDays(f.policyMilli),
                    statutory: toDays(f.statutoryMilli),
                  })}
                />
              ))}
            </div>
          )}
          <Field label={t('field')}>
            <Select
              aria-label={t('field')}
              value={chosen?.name ?? ''}
              onValueChange={setField}
              options={matrix.fields.map((f) => ({ value: f.name, label: f.label }))}
            />
          </Field>
          {chosen && (
            <div
              className="overflow-x-auto rounded-card border border-border outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
              role="region"
              aria-label={chosen.label}
              tabIndex={0}
            >
              <table className="w-full text-callout" aria-label={chosen.label}>
                <thead>
                  <tr className="border-b border-border text-left text-text-2">
                    <th scope="col" className="px-3 py-2 font-medium">
                      {t('grade')}
                    </th>
                    {matrix.types.map((code) => (
                      <th key={code} scope="col" className="px-3 py-2 font-medium">
                        {code}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.grades.map((grade) => (
                    <tr key={grade} className="border-b border-border last:border-0">
                      <th scope="row" className="px-3 py-2 text-left font-medium">
                        {grade}
                      </th>
                      {matrix.types.map((code) => (
                        <td key={code} className="num px-3 py-2">
                          {chosen.values[grade]?.[code] ?? ''}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
