'use client';

import { Banner, Button, DatePicker, Field, Select, Sheet, SheetContent, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { LIFE_EVENTS, type LifeEvent } from '@solarhr/module-benefits/client';
import { trpc } from '../../trpc/client';
import { useOrgToday } from '../org-today';
import { dayText, useBenefitError } from './hooks';
import { ProofUpload } from './proof-upload';

/** A marriage, birth, death or divorce, with its proof, opens a window to change who is covered. */
export function LifeEventSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('benefits.lifeEvent');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [event, setEvent] = useState('');
  const [date, setDate] = useState<string | null>(null);
  const [proof, setProof] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const send = trpc.benefits.mine.lifeEvent.useMutation({
    onSuccess: (r) => {
      toast({ title: t('opened', { date: dayText(r.closesOn) }), tone: 'positive' });
      void utils.benefits.invalidate();
      setEvent('');
      setDate(null);
      setProof(null);
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });

  const submit = () => {
    setError(null);
    if (!event || !date || !proof) {
      setError(t('incomplete'));
      return;
    }
    send.mutate({ event: event as LifeEvent, eventDate: date, proofDocumentId: proof });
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
              loading={send.isPending}
              onClick={submit}
              data-testid="event-submit"
            >
              {t('submit')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('event')} required>
            <Select
              value={event}
              onValueChange={setEvent}
              options={LIFE_EVENTS.map((e) => ({ value: e, label: t(`events.${e}`) }))}
              placeholder={t('pick')}
              aria-label={t('event')}
            />
          </Field>
          <Field label={t('date')} required>
            <DatePicker value={date} onValueChange={setDate} max={today} aria-label={t('date')} />
          </Field>
          <ProofUpload value={proof} onUploaded={setProof} label={t('proof')} />
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
