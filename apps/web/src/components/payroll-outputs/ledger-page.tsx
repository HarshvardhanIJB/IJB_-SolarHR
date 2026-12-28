'use client';

import {
  Badge,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Dialog,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { PayrollSectionNav } from '../payroll-run/section-nav';
import { LoadError } from '../load-error';
import { useDayLabel, useErrorText, useOutputsAccess, type MappingRow } from './hooks';
import { SettingsLinks } from './settings-links';

interface Draft {
  key: string;
  label: string | null;
  ledger: string;
  splitDepartment: boolean;
  splitCostCentre: boolean;
}

/** Which ledger each pay line posts to, from a date, and whether it is split by department and cost centre. */
export function LedgerPage() {
  const t = useTranslations('payrollOutputs.ledgers');
  const errorText = useErrorText();
  const access = useOutputsAccess();
  const day = useDayLabel();
  const params = useSearchParams();
  const runId = params.get('run');
  const list = trpc.payrollOutputs.mapping.list.useQuery(undefined, { retry: false });
  const needs = trpc.payrollOutputs.mapping.needs.useQuery(
    { runId: runId ?? '' },
    { retry: false, enabled: !!runId && access.mapping },
  );
  const run = trpc.payrollRun.runs.get.useQuery(
    { runId: runId ?? '' },
    { retry: false, enabled: !!runId },
  );
  const settings = trpc.payrollOutputs.cost.settings.useQuery(undefined, {
    retry: false,
    enabled: access.cost,
  });
  const releaseAccess = trpc.payrollOutputs.mapping.releaseAccess.useQuery(undefined, {
    retry: false,
    enabled: access.mapping,
  });
  const banks = trpc.payrollOutputs.mapping.bankNeeds.useQuery(
    { runId: runId ?? '' },
    { retry: false, enabled: !!runId && access.mapping },
  );
  const [editing, setEditing] = useState<Draft | null>(null);
  const current = (list.data ?? []).filter((m) => m.effectiveTo === null);
  const mapped = new Set((list.data ?? []).map((m) => m.key));
  // The run's pay lines and the accounts its bank files debit.
  const missing = [...(needs.data ?? []), ...(banks.data ?? [])].filter((n) => !mapped.has(n.key));
  const labelOf = (m: MappingRow) => m.label ?? t('unnamed');
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        {...(runId
          ? { back: { href: `/staff/payroll/runs/${runId}/journal`, label: t('backToJournal') } }
          : {})}
      />
      <PayrollSectionNav />
      <SettingsLinks />
      {list.isLoading && <Skeleton className="h-48" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {needs.isError && <LoadError query={needs} title={errorText(needs.error)} />}
      {banks.isError && <LoadError query={banks} title={errorText(banks.error)} />}
      {missing.length > 0 && (
        <Card padding="md" className="mb-6" data-testid="needed-list">
          <h2 className="text-headline">{t('neededTitle', { count: missing.length })}</h2>
          <p className="mt-1 text-callout text-text-2">{t('neededText')}</p>
          <ul className="mt-3 flex flex-col gap-2">
            {missing.map((n) => (
              <li
                key={n.key}
                className="flex flex-wrap items-center justify-between gap-2"
                data-testid="needed-row"
              >
                <span>{n.label}</span>
                <Button
                  size="sm"
                  onClick={() =>
                    setEditing({
                      key: n.key,
                      label: n.label,
                      ledger: '',
                      splitDepartment: n.kind === 'earning' || n.kind === 'employer',
                      splitCostCentre: n.kind === 'earning',
                    })
                  }
                >
                  {t('map')}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {list.data && current.length === 0 && missing.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {current.length > 0 && (
        <div className="overflow-x-auto rounded-card border border-border bg-surface shadow-card">
          <table
            className="w-full min-w-[40rem] border-collapse text-callout"
            aria-label={t('tableLabel')}
            data-testid="mappings"
          >
            <thead>
              <tr className="bg-surface-2 text-left text-caption text-text-2">
                <th scope="col" className="px-4 py-2">
                  {t('line')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('ledger')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('split')}
                </th>
                <th scope="col" className="px-3 py-2">
                  {t('from')}
                </th>
                <th scope="col" className="px-3 py-2">
                  <span className="sr-only">{t('actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {current.map((m) => (
                <tr key={m.id} className="border-t border-border" data-testid="mapping-row">
                  <td className="px-4 py-2">{labelOf(m)}</td>
                  <td className="px-3 py-2 font-medium">{m.ledger}</td>
                  <td className="px-3 py-2 text-text-2">
                    {[
                      m.splitDepartment ? t('byDepartment') : null,
                      m.splitCostCentre ? t('byCostCentre') : null,
                    ]
                      .filter(Boolean)
                      .join(' · ') || t('noSplit')}
                  </td>
                  <td className="px-3 py-2 text-text-2">{day(m.effectiveFrom)}</td>
                  <td className="px-3 py-2 text-right">
                    {access.mapping && (
                      <Button
                        size="sm"
                        onClick={() =>
                          setEditing({
                            key: m.key,
                            label: m.label,
                            ledger: m.ledger,
                            splitDepartment: m.splitDepartment,
                            splitCostCentre: m.splitCostCentre,
                          })
                        }
                        aria-label={t('changeFor', { line: labelOf(m) })}
                      >
                        {t('change')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Booking canEdit={access.mapping} />
      {access.cost && settings.isError && (
        <LoadError query={settings} title={errorText(settings.error)} />
      )}
      {access.cost && settings.data && (
        <NumberSetting
          name="minGroup"
          value={settings.data.costMinGroup}
          canEdit={access.mapping}
        />
      )}
      {access.mapping && releaseAccess.data && (
        <NumberSetting name="releaseAccess" value={releaseAccess.data.days} canEdit />
      )}
      {editing && (
        <MappingDialog
          draft={editing}
          defaultFrom={run.data?.periodFrom ?? null}
          onClose={() => setEditing(null)}
        />
      )}
      <p className="mt-6 text-callout text-text-2">
        <Link href="/staff/payroll" className="text-accent">
          {t('toRuns')}
        </Link>
      </p>
    </Page>
  );
}

const BASES = ['as_mapped', 'department', 'site'] as const;
const POSTINGS = ['with_run', 'separate'] as const;

/** The company's name in Tally, what a cost centre is, and how final settlements are posted. */
function Booking({ canEdit }: { canEdit: boolean }) {
  const errorText = useErrorText();
  const settings = trpc.payrollOutputs.journal.settings.useQuery(undefined, { retry: false });
  if (settings.isLoadingError)
    return <LoadError query={settings} title={errorText(settings.error)} />;
  if (!settings.data) return <Skeleton className="mt-6 h-48" rounded="card" />;
  return (
    <>
      {/* A refresh that failed leaves the settings on screen with the error above them. */}
      {settings.isError && <LoadError query={settings} title={errorText(settings.error)} />}
      <BookingForm saved={settings.data} canEdit={canEdit} />
    </>
  );
}

function BookingForm({
  saved,
  canEdit,
}: {
  saved: {
    tallyCompanies: Record<string, string>;
    entities: { id: string; name: string }[];
    costBasis: (typeof BASES)[number];
    settlementPosting: (typeof POSTINGS)[number];
  };
  canEdit: boolean;
}) {
  const t = useTranslations('payrollOutputs.ledgers.booking');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [companies, setCompanies] = useState(saved.tallyCompanies);
  const [basis, setBasis] = useState(saved.costBasis);
  const [posting, setPosting] = useState(saved.settlementPosting);
  const save = trpc.payrollOutputs.journal.saveSettings.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.payrollOutputs.journal.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Card padding="md" className="mt-6" data-testid="booking">
      <h2 className="text-headline">{t('title')}</h2>
      <div className="mt-3 grid gap-4 sm:grid-cols-3">
        {saved.entities.map((entity) => (
          <Field
            key={entity.id}
            label={t('company', { entity: entity.name })}
            hint={t('companyHint')}
          >
            <Input
              value={companies[entity.id] ?? ''}
              maxLength={120}
              disabled={!canEdit}
              onChange={(e) => setCompanies((was) => ({ ...was, [entity.id]: e.target.value }))}
            />
          </Field>
        ))}
        <Field label={t('costBasis')}>
          <Select
            aria-label={t('costBasis')}
            value={basis}
            disabled={!canEdit}
            onValueChange={(v) => setBasis(v as (typeof BASES)[number])}
            options={BASES.map((b) => ({ value: b, label: t(`bases.${b}`) }))}
          />
        </Field>
        <Field label={t('settlements')} hint={t('settlementsHint')}>
          <Select
            aria-label={t('settlements')}
            value={posting}
            disabled={!canEdit}
            onValueChange={(v) => setPosting(v as (typeof POSTINGS)[number])}
            options={POSTINGS.map((p) => ({ value: p, label: t(`postings.${p}`) }))}
          />
        </Field>
      </div>
      {canEdit && (
        <Button
          className="mt-3"
          loading={save.isPending}
          onClick={() =>
            save.mutate({
              tallyCompanies: companies,
              costBasis: basis,
              settlementPosting: posting,
            })
          }
          data-testid="booking-save"
        >
          {t('save')}
        </Button>
      )}
    </Card>
  );
}

const MOST = { minGroup: 50, releaseAccess: 90 } as const;

function NumberSetting({
  name,
  value,
  canEdit,
}: {
  name: keyof typeof MOST;
  value: number;
  canEdit: boolean;
}) {
  const t = useTranslations('payrollOutputs.ledgers');
  const max = MOST[name];
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const [n, setN] = useState(String(value));
  const save = trpc.payrollOutputs.cost.saveSettings.useMutation({
    onSuccess: () => {
      toast({ title: t(`${name}.saved`), tone: 'positive' });
      void utils.payrollOutputs.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Card padding="md" className="mt-6">
      <h2 className="text-headline">{t(`${name}.title`)}</h2>
      <p className="mt-1 text-callout text-text-2">{t(`${name}.text`)}</p>
      <div className="mt-3 flex items-end gap-3">
        <Field label={t(`${name}.label`)}>
          <Input
            type="number"
            min={1}
            max={max}
            value={n}
            disabled={!canEdit}
            onChange={(e) => setN(e.target.value)}
            className="w-24"
          />
        </Field>
        {canEdit && (
          <Button
            loading={save.isPending}
            disabled={!/^\d+$/.test(n) || Number(n) < 1 || Number(n) > max}
            onClick={() =>
              save.mutate(
                name === 'minGroup'
                  ? { costMinGroup: Number(n) }
                  : { releaseAccessDays: Number(n) },
              )
            }
          >
            {t(`${name}.save`)}
          </Button>
        )}
      </div>
    </Card>
  );
}

function MappingDialog({
  draft,
  defaultFrom,
  onClose,
}: {
  draft: Draft;
  /** A run being worked on: its first day, so the mapping covers it. */
  defaultFrom: string | null;
  onClose: () => void;
}) {
  const t = useTranslations('payrollOutputs.ledgers.dialog');
  const errorText = useErrorText();
  const today = useOrgToday();
  const utils = trpc.useUtils();
  const [ledger, setLedger] = useState(draft.ledger);
  const key = draft.key;
  const [dept, setDept] = useState(draft.splitDepartment);
  const [cc, setCc] = useState(draft.splitCostCentre);
  const [from, setFrom] = useState(defaultFrom ?? today);
  const save = trpc.payrollOutputs.mapping.save.useMutation({
    onSuccess: () => {
      toast({ title: t('saved'), tone: 'positive' });
      void utils.payrollOutputs.mapping.invalidate();
      void utils.payrollOutputs.journal.invalidate();
      onClose();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={draft.label ?? t('title')}
        description={t('text')}
        size="md"
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={ledger.trim().length < 2 || key.trim() === '' || !from}
              loading={save.isPending}
              onClick={() =>
                save.mutate({
                  key: key.trim(),
                  ...(draft.label ? { label: draft.label } : {}),
                  ledger: ledger.trim(),
                  splitDepartment: dept,
                  splitCostCentre: cc,
                  effectiveFrom: from,
                })
              }
              data-testid="mapping-save"
            >
              {t('save')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('ledger')}>
            <Input
              value={ledger}
              onChange={(e) => setLedger(e.target.value)}
              maxLength={100}
              spellCheck={false}
              autoComplete="off"
              data-testid="mapping-ledger"
            />
          </Field>
          <Checkbox
            checked={dept}
            onCheckedChange={(v) => setDept(v === true)}
            label={t('byDepartment')}
          />
          <Checkbox
            checked={cc}
            onCheckedChange={(v) => setCc(v === true)}
            label={t('byCostCentre')}
          />
          <Field label={t('from')} hint={t('fromHint')}>
            <DatePicker
              value={from || null}
              onValueChange={(d) => setFrom(d ?? '')}
              today={today}
            />
          </Field>
          <Badge tone="neutral" icon={false}>
            {t('effective')}
          </Badge>
        </div>
      </DialogContent>
    </Dialog>
  );
}
