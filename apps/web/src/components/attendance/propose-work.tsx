'use client';

import {
  Badge,
  Button,
  Card,
  CardHeader,
  DatePicker,
  Field,
  Input,
  Select,
  toast,
} from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { formatDay, useErrorText } from './hooks';

type Kind = 'overtime' | 'off_day';

/**
 * A reporting manager asks someone to do extra work. It counts only once that person accepts it, and
 * they may refuse. Shown only to someone with reports who have an overtime class.
 */
export function ProposeWork() {
  const t = useTranslations('attendance.extraWork');
  const locale = useLocale();
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const reports = trpc.attendance.duty.reports.useQuery(undefined, { retry: false });
  const proposed = trpc.attendance.duty.proposed.useQuery(undefined, { retry: false });
  const [personId, setPersonId] = useState('');
  const [workDate, setWorkDate] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind>('off_day');
  const [hours, setHours] = useState('');
  const [reason, setReason] = useState('');
  const propose = trpc.attendance.duty.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('proposalSent'), tone: 'positive' });
      setReason('');
      setHours('');
      void utils.attendance.invalidate();
    },
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  if (reports.isLoadingError) {
    return <LoadError query={reports} title={errorText(reports.error)} />;
  }
  if (!reports.data || reports.data.length === 0) return null;
  const minutes = Math.round(Number(hours) * 60);
  const ready =
    personId !== '' &&
    workDate !== null &&
    minutes >= 1 &&
    minutes <= 1440 &&
    reason.trim().length >= 3;
  return (
    <Card className="mt-6">
      <CardHeader title={t('proposeTitle')} subtitle={t('proposeNote')} />
      {reports.isError && <LoadError query={reports} title={errorText(reports.error)} />}
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ready)
            propose.mutate({
              personId,
              workDate,
              kind,
              plannedMinutes: minutes,
              reason: reason.trim(),
            });
        }}
      >
        <Field label={t('person')}>
          <Select
            aria-label={t('person')}
            value={personId}
            placeholder={t('choosePerson')}
            onValueChange={setPersonId}
            options={reports.data.map((r) => ({ value: r.personId, label: r.name }))}
          />
        </Field>
        <Field label={t('kind')}>
          <Select
            aria-label={t('kind')}
            value={kind}
            onValueChange={(v) => setKind(v as Kind)}
            options={(['off_day', 'overtime'] as const).map((v) => ({ value: v, label: t(v) }))}
          />
        </Field>
        <Field label={t('date')}>
          <DatePicker value={workDate} onValueChange={setWorkDate} />
        </Field>
        <Field label={t('hours')}>
          <Input
            inputMode="decimal"
            value={hours}
            onChange={(e) => setHours(e.target.value.replace(/[^0-9.]/g, ''))}
            aria-label={t('hours')}
          />
        </Field>
        <Field label={t('reason')}>
          <Input
            value={reason}
            maxLength={1000}
            onChange={(e) => setReason(e.target.value)}
            aria-label={t('reason')}
          />
        </Field>
        <div>
          <Button variant="primary" type="submit" disabled={!ready} loading={propose.isPending}>
            {t('propose')}
          </Button>
        </div>
      </form>
      {proposed.isLoadingError && <LoadError query={proposed} title={errorText(proposed.error)} />}
      {proposed.data && proposed.data.length > 0 && (
        <ul className="mt-4 flex flex-col divide-y divide-border" data-testid="proposed-work">
          {proposed.data.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center gap-2 py-3">
              <span className="min-w-0 flex-1">
                <span className="block text-body">{row.name}</span>
                <span className="block text-callout text-text-2">
                  {formatDay(row.workDate, locale)} · {t(row.kind)}
                </span>
              </span>
              <Badge tone={row.status === 'approved' ? 'positive' : 'neutral'}>
                {t(`status.${row.status as 'pending'}`)}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
