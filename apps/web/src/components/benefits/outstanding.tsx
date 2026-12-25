'use client';

import { Banner, Button, Card, Field, Sheet, SheetContent, Textarea, toast } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { dayText, useBenefitAccess, useBenefitError, useMoney } from './hooks';

type Owed = {
  personId: string;
  policyId: string;
  fullName: string;
  amountPaise: string;
  canWriteOff: boolean;
};

/** What people who have left never paid: HR asks to write it off, a second person approves. */
export function Outstanding() {
  const t = useTranslations('benefits.leavers');
  const money = useMoney();
  const access = useBenefitAccess();
  const list = trpc.benefits.leavers.list.useQuery(undefined, { retry: false });
  const [writing, setWriting] = useState<Owed | null>(null);

  // A failed refresh keeps what was loaded, with the error above it.
  if (!list.data?.length) return list.isError ? <LoadError query={list} /> : null;
  return (
    <section className="flex flex-col gap-2" aria-label={t('title')} data-testid="leaver-premiums">
      <h2 className="text-headline">{t('title')}</h2>
      {list.isError && <LoadError query={list} />}
      {list.data.map((r) => (
        <Card
          key={`${r.personId}:${r.policyId}`}
          className="flex flex-col gap-2"
          data-testid="leaver-premium"
        >
          <p className="text-callout">
            {r.fullName}
            {r.employeeCode ? ` · ${r.employeeCode}` : ''}
          </p>
          <p className="text-caption text-text-2">
            {t('line', { policy: r.policyName, date: dayText(r.leftOn) })}
          </p>
          <p className="num text-callout">{t('owed', { amount: money(r.amountPaise) })}</p>
          {r.waiting ? (
            <p className="text-caption text-text-2">{t('waiting')}</p>
          ) : (
            <>
              {!r.canWriteOff && <p className="text-caption text-text-2">{t('later')}</p>}
              {access.manage && (
                <div>
                  <Button size="sm" onClick={() => setWriting(r)}>
                    {t(r.canWriteOff ? 'writeOff' : 'noRun')}
                  </Button>
                </div>
              )}
            </>
          )}
        </Card>
      ))}
      {writing && <WriteOff owed={writing} onClose={() => setWriting(null)} />}
    </section>
  );
}

function WriteOff({ owed, onClose }: { owed: Owed; onClose: () => void }) {
  const t = useTranslations('benefits.leavers');
  const tc = useTranslations('benefits.common');
  const money = useMoney();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const [error, setError] = useState<string | null>(null);
  // Before the final pay is locked, HR says why none ever will be; the approver reads it.
  const [reason, setReason] = useState('');
  const send = trpc.benefits.leavers.writeOff.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      void utils.benefits.invalidate();
      void utils.approvals.invalidate();
      onClose();
    },
    onError: (e) => setError(errorText(e)),
  });
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        title={`${t('confirmTitle')}: ${owed.fullName}`}
        description={t('confirmBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={send.isPending}
              disabled={!owed.canWriteOff && reason.trim().length < 10}
              onClick={() =>
                send.mutate({
                  personId: owed.personId,
                  policyId: owed.policyId,
                  ...(owed.canWriteOff ? {} : { noPayRunReason: reason.trim() }),
                })
              }
            >
              {t('writeOff')}
            </Button>
          </>
        }
      >
        <p className="num text-title">{money(owed.amountPaise)}</p>
        {!owed.canWriteOff && (
          <Field label={t('reason')} required>
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={300}
              aria-label={t('reason')}
            />
          </Field>
        )}
        {error && <Banner tone="negative" title={error} />}
      </SheetContent>
    </Sheet>
  );
}
