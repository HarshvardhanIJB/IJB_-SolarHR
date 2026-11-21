'use client';

import { Button, Dialog, DialogContent, Field, Textarea, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { BreakdownTable } from './breakdown-table';
import { percentText, rupees, useOffersError } from './hooks';

/**
 * Shows the pay of one version in clear. It needs a reason, which is logged with the reveal; the
 * amounts are held in this dialog only and are gone when it closes.
 */
export function RevealDialog({
  offerId,
  versionNo,
  open,
  onOpenChange,
}: {
  offerId: string;
  versionNo: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations('offers.reveal');
  const errorText = useOffersError();
  const [reason, setReason] = useState('');
  const reveal = trpc.offers.reveal.useMutation({
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  const data = reveal.data;
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setReason('');
      reveal.reset();
    }
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent
        title={t('title', { version: versionNo })}
        description={data ? t('shown') : t('description')}
        size="md"
        footer={
          data ? (
            <Button variant="primary" onClick={() => close(false)}>
              {t('done')}
            </Button>
          ) : (
            <>
              <Button onClick={() => close(false)}>{t('cancel')}</Button>
              <Button
                variant="primary"
                loading={reveal.isPending}
                disabled={reason.trim().length < 5}
                onClick={() => reveal.mutate({ offerId, versionNo, reason: reason.trim() })}
                data-testid="reveal-confirm"
              >
                {t('confirm')}
              </Button>
            </>
          )
        }
      >
        {data ? (
          <div className="flex flex-col gap-4" data-testid="revealed">
            <dl className="grid grid-cols-2 gap-3 text-callout">
              <div>
                <dt className="text-text-2">{t('annual')}</dt>
                <dd className="num text-title-3 font-semibold" data-testid="revealed-annual">
                  {rupees(data.annualPayPaise)}
                </dd>
              </div>
              <div>
                <dt className="text-text-2">{t('monthly')}</dt>
                <dd className="num text-title-3 font-semibold">{rupees(data.monthlyPaise)}</dd>
              </div>
              {data.currentPayPaise && (
                <>
                  <div>
                    <dt className="text-text-2">{t('current')}</dt>
                    <dd className="num font-medium">{rupees(data.currentPayPaise)}</dd>
                  </div>
                  <div>
                    <dt className="text-text-2">{t('change')}</dt>
                    <dd className="font-medium">
                      {data.changeBasisPoints === null ? '—' : percentText(data.changeBasisPoints)}
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <BreakdownTable data={data.breakdown} testId="revealed-breakdown" />
          </div>
        ) : (
          <Field label={t('reason')} required hint={t('reasonHint')}>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={200}
              data-testid="reveal-reason"
            />
          </Field>
        )}
      </DialogContent>
    </Dialog>
  );
}
