'use client';

import {
  Badge,
  Banner,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  Field,
  Input,
  toast,
} from '@solarhr/ui';
import { parseDays } from '@solarhr/module-leave/client';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { toDays, useErrorText } from './hooks';

/** On "My leave": ask for leave to be paid instead of taken, and see what became of earlier asks. */
export function EncashSection() {
  const t = useTranslations('leave.encash');
  const errorText = useErrorText();
  const utils = trpc.useUtils();
  const options = trpc.leave.me.encashOptions.useQuery(undefined, { retry: false });
  const list = trpc.leave.encashments.list.useQuery(undefined, { retry: false });
  const save = trpc.leave.me.encash.useMutation();
  const [asking, setAsking] = useState<string | null>(null);
  const [days, setDays] = useState('');
  const [failure, setFailure] = useState<string | null>(null);
  const open = (options.data ?? []).find((o) => o.leaveTypeId === asking);
  // Only the reader's own rows carry an amount, and they are the ones shown here.
  const mine = (list.data ?? []).filter((r) => r.amount !== null);
  if ((options.data ?? []).length === 0 && mine.length === 0) return null;
  const milli = parseDays(days);

  return (
    <section aria-labelledby="encash" className="mt-8" data-testid="encash">
      <h2 id="encash" className="mb-3 text-headline">
        {t('title')}
      </h2>
      <ul className="flex flex-col gap-2">
        {(options.data ?? []).map((o) => (
          <li
            key={o.leaveTypeId}
            className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border p-3 text-callout"
          >
            <span>
              {t('option', { type: o.typeName, days: toDays(o.encashableMilli), keep: o.keepDays })}
            </span>
            <Button
              size="sm"
              disabled={o.encashableMilli <= 0}
              onClick={() => {
                setFailure(null);
                setDays('');
                setAsking(o.leaveTypeId);
              }}
            >
              {t('ask')}
            </Button>
          </li>
        ))}
        {mine.map((row) => (
          <li key={row.id} className="flex flex-wrap items-center gap-3 px-3 text-callout">
            <span>{t('line', { type: row.typeName, days: toDays(row.milliDays) })}</span>
            <Badge tone={row.status === 'paid' ? 'positive' : 'neutral'}>
              {t(`states.${row.status as 'approved'}`)}
            </Badge>
          </li>
        ))}
      </ul>
      <Dialog open={!!open} onOpenChange={(next) => !next && setAsking(null)}>
        <DialogContent
          title={t('dialogTitle')}
          description={t('dialogBody')}
          size="sm"
          footer={
            <>
              <DialogClose asChild>
                <Button>{t('cancel')}</Button>
              </DialogClose>
              <Button
                variant="primary"
                loading={save.isPending}
                disabled={!milli || milli <= 0}
                onClick={async () => {
                  setFailure(null);
                  try {
                    await save.mutateAsync({ leaveTypeId: asking!, milliDays: milli! });
                    await Promise.all([utils.leave.invalidate(), utils.approvals.invalidate()]);
                    toast({ tone: 'positive', title: t('sent') });
                    setAsking(null);
                  } catch (error) {
                    setFailure(errorText(error));
                  }
                }}
              >
                {t('send')}
              </Button>
            </>
          }
        >
          {failure && <Banner tone="negative" title={failure} />}
          <Field label={t('days')}>
            <Input inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} />
          </Field>
        </DialogContent>
      </Dialog>
    </section>
  );
}
