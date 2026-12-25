'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  DatePicker,
  Dialog,
  DialogContent,
  Field,
  Input,
  MonthPicker,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { ApprovalActions } from '../records/approval-actions';
import { LoadError } from '../load-error';
import { dayText } from '../loans/hooks';
import type { RouterOutputs as All } from '../org/hooks';
import { monthLabel, useTaxError } from './hooks';

type Settings = All['taxDeclarations']['windows'];
type Year = Settings['years'][number];
type Window = NonNullable<Year['active']>;

/** The dates of each tax year and the joiner's days. New dates wait for a second person. */
export function TaxSettingsPage() {
  const t = useTranslations('taxDeclarations.settings');
  const fail = useTaxError();
  const query = trpc.taxDeclarations.windows.useQuery(undefined, { retry: false });
  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  const data = query.data!;
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} size="medium" />
      <div className="flex flex-col gap-4">
        {data.years.map((year) => (
          <YearCard key={year.taxYear} year={year} today={data.today} canManage={data.canManage} />
        ))}
        <Joiners days={data.joinerDays} canManage={data.canManage} />
      </div>
    </Page>
  );
}

function Dates({ value }: { value: Window }) {
  const t = useTranslations('taxDeclarations.settings');
  return (
    <dl className="mt-2 grid gap-1 text-callout sm:grid-cols-[max-content_1fr] sm:gap-x-4">
      <dt className="text-text-2">{t('declare')}</dt>
      <dd>{t('range', { from: dayText(value.declareOpens), to: dayText(value.declareCloses) })}</dd>
      <dt className="text-text-2">{t('proofs')}</dt>
      <dd>{t('range', { from: dayText(value.proofOpens), to: dayText(value.proofCloses) })}</dd>
      <dt className="text-text-2">{t('cutoff')}</dt>
      <dd>{monthLabel(value.verifiedOnlyFrom)}</dd>
    </dl>
  );
}

function YearCard({ year, today, canManage }: { year: Year; today: string; canManage: boolean }) {
  const t = useTranslations('taxDeclarations.settings');
  const [editing, setEditing] = useState(false);
  return (
    <Card padding="md" data-testid="tax-year-card" data-year={year.taxYear}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-headline">{t('year', { year: year.taxYear })}</h2>
        {canManage && !year.pending && (
          <Button onClick={() => setEditing(true)}>{year.active ? t('propose') : t('set')}</Button>
        )}
      </div>
      {year.active ? (
        <Dates value={year.active} />
      ) : (
        <p className="mt-2 text-callout text-text-2">{t('none')}</p>
      )}
      {year.pending && (
        <div className="mt-3 rounded-card border border-border bg-surface-2 p-3">
          <Badge tone="warning">{t('pending')}</Badge>
          <Dates value={year.pending} />
          <div className="mt-2 flex flex-wrap gap-2">
            <ApprovalActions entityType="tax.declaration_window" entityId={year.pending.id} />
          </div>
        </div>
      )}
      {editing && <WindowDialog year={year} today={today} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function WindowDialog({
  year,
  today,
  onClose,
}: {
  year: Year;
  today: string;
  onClose: () => void;
}) {
  const t = useTranslations('taxDeclarations.settings');
  const fail = useTaxError();
  const utils = trpc.useUtils();
  const propose = trpc.taxDeclarations.proposeWindow.useMutation();
  const from = year.active;
  const [value, setValue] = useState({
    declareOpens: from?.declareOpens ?? '',
    declareCloses: from?.declareCloses ?? '',
    proofOpens: from?.proofOpens ?? '',
    proofCloses: from?.proofCloses ?? '',
    verifiedOnlyFrom: from?.verifiedOnlyFrom.slice(0, 7) ?? '',
  });
  const set = (key: keyof typeof value, v: string | null) =>
    setValue((x) => ({ ...x, [key]: v ?? '' }));
  const complete = Object.values(value).every(Boolean);
  const date = (key: 'declareOpens' | 'declareCloses' | 'proofOpens' | 'proofCloses') => (
    <Field label={t(key)} required>
      <DatePicker value={value[key] || null} today={today} onValueChange={(v) => set(key, v)} />
    </Field>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        title={year.active ? t('propose') : t('set')}
        description={t('year', { year: year.taxYear })}
        footer={
          <>
            <Button onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              disabled={!complete}
              loading={propose.isPending}
              onClick={() =>
                propose.mutate(
                  { taxYear: year.taxYear, ...value },
                  {
                    onSuccess: () => {
                      toast({ title: t('sent'), tone: 'positive' });
                      void utils.invalidate();
                      onClose();
                    },
                    onError: (error) => toast({ title: fail(error), tone: 'negative' }),
                  },
                )
              }
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          {date('declareOpens')}
          {date('declareCloses')}
          {date('proofOpens')}
          {date('proofCloses')}
          <Field label={t('cutoffMonth')} required className="sm:col-span-2">
            <MonthPicker
              aria-label={t('cutoffMonth')}
              value={value.verifiedOnlyFrom || null}
              min={year.start.slice(0, 7)}
              max={year.end.slice(0, 7)}
              today={today}
              onValueChange={(v) => set('verifiedOnlyFrom', v)}
            />
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Joiners({ days, canManage }: { days: number; canManage: boolean }) {
  const t = useTranslations('taxDeclarations.settings');
  const fail = useTaxError();
  const utils = trpc.useUtils();
  const save = trpc.taxDeclarations.saveJoinerDays.useMutation();
  const [value, setValue] = useState(String(days));
  const number = Number(value);
  const valid = value !== '' && Number.isInteger(number) && number >= 0 && number <= 366;
  return (
    <Card padding="md">
      <h2 className="text-headline">{t('joinerTitle')}</h2>
      {!canManage && <Banner tone="info" title={t('joinerDays')} />}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Field label={t('joinerDays')}>
          <Input
            inputMode="numeric"
            value={value}
            disabled={!canManage}
            onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        {canManage && (
          <Button
            disabled={!valid || number === days}
            loading={save.isPending}
            onClick={() =>
              save.mutate(
                { joinerDays: number },
                {
                  onSuccess: () => {
                    toast({ title: t('saved'), tone: 'positive' });
                    void utils.taxDeclarations.windows.invalidate();
                  },
                  onError: (error) => toast({ title: fail(error), tone: 'negative' }),
                },
              )
            }
          >
            {t('save')}
          </Button>
        )}
      </div>
    </Card>
  );
}
