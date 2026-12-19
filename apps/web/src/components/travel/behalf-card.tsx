'use client';

import { Button, Card, Checkbox, DatePicker, Field, Textarea, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { useErrorText, type TripDetail } from './hooks';

/*
 * What Finance may do for a traveller who has left or let an advance go stale: say the days, hand in
 * what was entered, or cancel. Each needs a reason, and whoever does it does not confirm the figures.
 */
export function BehalfCard({
  data,
  tripId,
  refresh,
}: {
  data: TripDetail;
  tripId: string;
  refresh: () => void;
}) {
  const t = useTranslations('travel.behalf');
  const errorText = useErrorText();
  const [reason, setReason] = useState('');
  const planned = data.trip.startsOn ?? data.today;
  const [startOn, setStartOn] = useState(planned <= data.today ? planned : data.today);
  const [returnOn, setReturnOn] = useState(data.today);
  const [leaveOut, setLeaveOut] = useState(false);
  const done = {
    onSuccess: () => {
      setReason('');
      toast({ title: t('saved'), tone: 'positive' as const });
      refresh();
    },
    onError: (error: unknown) => toast({ title: errorText(error), tone: 'negative' as const }),
  };
  const travelled = trpc.travel.behalf.travelled.useMutation(done);
  const handIn = trpc.travel.behalf.handIn.useMutation(done);
  const cancel = trpc.travel.behalf.cancel.useMutation(done);
  const can = data.can.behalf;
  if (!can) return null;
  const short = reason.trim().length < 10;
  const name = data.trip.personName;

  return (
    <Card padding="md" data-testid="behalf-card">
      <h2 className="text-headline">{t('title', { name })}</h2>
      <p className="mt-1 mb-3 text-callout text-text-2">
        {t(can.why === 'left' ? 'left' : 'stale')}
      </p>
      {can.travel && (
        <div className="mb-3 grid gap-4 sm:grid-cols-2">
          <Field label={t('startedOn')} required>
            <DatePicker
              value={startOn}
              max={data.today}
              today={data.today}
              clearable={false}
              onValueChange={(d) => {
                if (!d) return;
                setStartOn(d);
                if (returnOn < d) setReturnOn(d);
              }}
            />
          </Field>
          <Field label={t('returnedOn')} required>
            <DatePicker
              value={returnOn}
              min={startOn}
              max={data.today}
              today={data.today}
              clearable={false}
              onValueChange={(d) => d && setReturnOn(d)}
            />
          </Field>
        </div>
      )}
      {can.handIn && can.billsNotHandedIn > 0 && (
        <div className="mb-3">
          <Checkbox
            label={t('leaveOut', { count: can.billsNotHandedIn })}
            checked={leaveOut}
            onCheckedChange={(v) => setLeaveOut(v === true)}
          />
        </div>
      )}
      <Field label={t('reason')} required hint={t('reasonHint')}>
        <Textarea
          value={reason}
          rows={2}
          maxLength={400}
          onChange={(e) => setReason(e.target.value)}
          data-testid="behalf-reason"
        />
      </Field>
      <div className="mt-3 flex flex-wrap gap-2">
        {can.travel && (
          <Button
            variant="primary"
            disabled={short}
            loading={travelled.isPending}
            onClick={() => travelled.mutate({ tripId, startOn, returnOn, reason })}
            data-testid="behalf-travelled"
          >
            {t('travelled')}
          </Button>
        )}
        {can.handIn && (
          <Button
            variant={can.travel ? 'secondary' : 'primary'}
            disabled={short}
            loading={handIn.isPending}
            onClick={() => handIn.mutate({ tripId, reason, leaveOutBills: leaveOut })}
            data-testid="behalf-hand-in"
          >
            {t('handIn')}
          </Button>
        )}
        {can.cancel && (
          <Button
            variant="destructive"
            disabled={short}
            loading={cancel.isPending}
            onClick={() => cancel.mutate({ tripId, reason })}
            data-testid="behalf-cancel"
          >
            {t('cancel')}
          </Button>
        )}
      </div>
    </Card>
  );
}
