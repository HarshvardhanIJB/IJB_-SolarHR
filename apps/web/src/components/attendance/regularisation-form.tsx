'use client';

import { Banner, Button, Field, Input, Select, Textarea } from '@solarhr/ui';
import { zonedMs } from '@solarhr/module-attendance/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useClock, useErrorText } from './hooks';

type Kind = 'missed_punch' | 'wrong_time' | 'wfh' | 'on_duty';

/**
 * Asks for a correction to one day: a missed or wrong punch (with the times it should have), or
 * the whole day as work from home or on duty. A reason is required. The reporting manager decides.
 */
export function RegularisationForm({
  date,
  onDone,
  onCancel,
}: {
  date: string;
  onDone: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('attendance.regularise');
  const errorText = useErrorText();
  const clock = useClock();
  const utils = trpc.useUtils();
  const request = trpc.attendance.regularisations.request.useMutation();
  const [kind, setKind] = useState<Kind>('missed_punch');
  const [inTime, setInTime] = useState('');
  const [outTime, setOutTime] = useState('');
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const timed = kind === 'missed_punch' || kind === 'wrong_time';

  const submit = async () => {
    setFailure(null);
    try {
      const instant = (hhmm: string) =>
        hhmm ? new Date(zonedMs(date, hhmm, clock.timeZone)).toISOString() : null;
      await request.mutateAsync({
        workDate: date,
        kind,
        requestedIn: timed ? instant(inTime) : null,
        requestedOut: timed ? instant(outTime) : null,
        reason,
      });
      await Promise.all([
        utils.attendance.regularisations.invalidate(),
        utils.attendance.day.invalidate(),
      ]);
      onDone();
    } catch (error) {
      setFailure(errorText(error));
    }
  };

  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      aria-label={t('title')}
    >
      <p className="text-callout text-text-2">{t('intro')}</p>
      {failure && <Banner tone="negative" title={failure} />}
      <Field label={t('kind')}>
        <Select
          aria-label={t('kind')}
          value={kind}
          onValueChange={(v) => setKind(v as Kind)}
          options={[
            { value: 'missed_punch', label: t('kinds.missed_punch') },
            { value: 'wrong_time', label: t('kinds.wrong_time') },
            { value: 'wfh', label: t('kinds.wfh') },
            { value: 'on_duty', label: t('kinds.on_duty') },
          ]}
        />
      </Field>
      {timed && (
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('inTime')} hint={t('timeHint')}>
            <Input type="time" value={inTime} onChange={(e) => setInTime(e.target.value)} />
          </Field>
          <Field label={t('outTime')}>
            <Input type="time" value={outTime} onChange={(e) => setOutTime(e.target.value)} />
          </Field>
        </div>
      )}
      <Field label={t('reason')} required hint={t('reasonHint')}>
        <Textarea
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={500}
        />
      </Field>
      <div className="flex justify-end gap-2">
        <Button type="button" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button
          type="submit"
          variant="primary"
          loading={request.isPending}
          data-testid="send-correction"
        >
          {t('send')}
        </Button>
      </div>
    </form>
  );
}
