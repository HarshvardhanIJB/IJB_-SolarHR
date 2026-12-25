'use client';

import {
  Banner,
  Button,
  Card,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CountFields, toDenominations, totalOf, type Count } from './count-fields';
import { useDay, useErrorText, useFail, useMoney } from './hooks';
import { Fact, Facts } from './parts';

/** The custodian counts the cash; the difference from the book shows as they type. */
export function DayCloseForm({ floatId }: { floatId: string }) {
  const t = useTranslations('pettyCash.dayForm');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const day = useDay();
  const router = useRouter();
  const errorText = useErrorText();
  const fail = useFail();
  const utils = trpc.useUtils();
  const detail = trpc.pettyCash.floats.get.useQuery({ id: floatId }, { retry: false });
  const [count, setCount] = useState<Count>({});
  const [reason, setReason] = useState('');
  const close = trpc.pettyCash.days.close.useMutation({
    onSuccess: (result) => {
      toast({
        title: result.reviewStatus === 'pending' ? t('reviewNeeded') : t('done'),
        tone: 'positive',
      });
      void utils.pettyCash.floats.get.invalidate({ id: floatId });
      router.push(`/staff/petty-cash/days/${result.id}`);
    },
    onError: fail,
  });

  if (detail.isLoading) return <PageSkeleton kind="record" label={t('title')} />;
  if (!detail.data) return <LoadError query={detail} title={errorText(detail.error)} />;
  const { float, day: open, canRecord } = detail.data;
  const counted = totalOf(count);
  const difference = open ? counted - BigInt(open.closingPaise) : 0n;
  const entered = Object.keys(toDenominations(count)).length > 0;
  const needsReason = difference !== 0n;
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={open ? `${float.code} · ${day(open.day)}. ${t('subtitle')}` : float.name}
        back={{ href: `/staff/petty-cash/${floatId}`, label: c('backFloat') }}
      />
      {!open || !canRecord ? (
        <Banner tone="info" title={t('nothing')} />
      ) : (
        <Card padding="md">
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              close.mutate({
                floatId,
                day: open.day,
                denominations: toDenominations(count),
                reason: needsReason ? reason : null,
              });
            }}
          >
            <CountFields count={count} onChange={setCount} />
            <Facts>
              <Fact label={t('book')} value={money(open.closingPaise)} testId="book" />
              <Fact label={t('counted')} value={money(counted)} testId="counted" />
              <Fact label={t('difference')} value={money(difference)} testId="difference" />
            </Facts>
            {needsReason && entered && (
              <Field label={t('reason')} hint={t('reasonHint')} required>
                <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              </Field>
            )}
            <div>
              <Button
                type="submit"
                variant="primary"
                disabled={needsReason && reason.trim().length < 5}
                loading={close.isPending}
              >
                {t('submit')}
              </Button>
            </div>
          </form>
        </Card>
      )}
    </Page>
  );
}
