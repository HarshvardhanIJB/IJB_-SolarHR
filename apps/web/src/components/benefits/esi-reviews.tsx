'use client';

import {
  Banner,
  Button,
  Card,
  DatePicker,
  Field,
  Select,
  Sheet,
  SheetContent,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useOrgToday } from '../org-today';
import { dayText, useBenefitAccess, useBenefitError } from './hooks';

export type Review = {
  personId: string;
  fullName: string;
  policies: { policyId: string; name: string }[];
};

/** Members whose ESI answer changed since they enrolled: HR keeps the cover or proposes ending it. */
export function EsiReviews() {
  const t = useTranslations('benefits.reviews');
  const access = useBenefitAccess();
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const list = trpc.benefits.reviews.list.useQuery(undefined, { retry: false });
  const [ending, setEnding] = useState<Review | null>(null);
  const keep = trpc.benefits.reviews.keep.useMutation({
    onSuccess: () => {
      toast({ title: t('kept'), tone: 'positive' });
      void utils.benefits.invalidate();
    },
    onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
  });

  // A failed refresh keeps what was loaded, with the error above it.
  if (!list.data?.length) return list.isError ? <LoadError query={list} /> : null;
  return (
    <section className="flex flex-col gap-2" aria-label={t('title')} data-testid="esi-reviews">
      <h2 className="text-headline">{t('title')}</h2>
      {list.isError && <LoadError query={list} />}
      {list.data.map((r) => (
        <Card key={r.personId} className="flex flex-col gap-2" data-testid="esi-review">
          <p className="text-callout">
            {r.fullName}
            {r.employeeCode ? ` · ${r.employeeCode}` : ''}
          </p>
          <p className="text-caption text-text-2">
            {t(r.covered ? 'nowCovered' : 'nowNot')} {t('since', { date: dayText(r.changedOn) })} ·{' '}
            {r.policies.map((x) => x.name).join(', ')}
          </p>
          {access.manage && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                loading={keep.isPending}
                onClick={() => keep.mutate({ personId: r.personId })}
                data-testid="esi-keep"
              >
                {t('keep')}
              </Button>
              <Button size="sm" onClick={() => setEnding(r)}>
                {t('end')}
              </Button>
            </div>
          )}
        </Card>
      ))}
      {ending && <EndCover review={ending} onClose={() => setEnding(null)} />}
    </section>
  );
}

export function EndCover({ review, onClose }: { review: Review; onClose: () => void }) {
  const t = useTranslations('benefits.reviews');
  const tc = useTranslations('benefits.common');
  const errorText = useBenefitError();
  const utils = trpc.useUtils();
  const today = useOrgToday();
  const [policy, setPolicy] = useState(review.policies[0]?.policyId ?? '');
  const [from, setFrom] = useState<string | null>(today);
  const [error, setError] = useState<string | null>(null);
  const send = trpc.benefits.reviews.endCover.useMutation({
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
        title={`${t('endTitle')}: ${review.fullName}`}
        description={t('endBody')}
        footer={
          <>
            <Button onClick={onClose}>{tc('cancel')}</Button>
            <Button
              variant="primary"
              loading={send.isPending}
              disabled={!policy || !from}
              onClick={() =>
                send.mutate({ personId: review.personId, policyId: policy, from: from! })
              }
            >
              {t('send')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <Field label={t('policy')} required>
            <Select
              value={policy}
              onValueChange={setPolicy}
              options={review.policies.map((x) => ({ value: x.policyId, label: x.name }))}
              aria-label={t('policy')}
            />
          </Field>
          <Field label={t('from')} required>
            <DatePicker value={from} onValueChange={setFrom} aria-label={t('from')} />
          </Field>
          {error && <Banner tone="negative" title={error} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
