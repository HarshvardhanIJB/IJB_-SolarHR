'use client';

import {
  Button,
  Card,
  Field,
  Input,
  Page,
  PageHeader,
  PageSkeleton,
  Select,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { CountFields, toDenominations, totalOf, type Count } from './count-fields';
import { useErrorText, useFail, useMoney } from './hooks';
import { Fact, Facts } from './parts';

/** Starts a handover: the incoming custodian and the count both will sign. */
export function HandoverForm({ floatId }: { floatId: string }) {
  const t = useTranslations('pettyCash.handover');
  const d = useTranslations('pettyCash.dayForm');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const router = useRouter();
  const errorText = useErrorText();
  const fail = useFail();
  const detail = trpc.pettyCash.floats.get.useQuery({ id: floatId }, { retry: false });
  const options = trpc.pettyCash.floats.options.useQuery(undefined, { retry: false });
  const [incoming, setIncoming] = useState('');
  const [count, setCount] = useState<Count>({});
  const [reason, setReason] = useState('');
  const start = trpc.pettyCash.handovers.start.useMutation({
    onSuccess: (result) => {
      toast({ title: t('started'), tone: 'positive' });
      router.push(`/staff/petty-cash/changes/${result.changeId}`);
    },
    onError: fail,
  });

  if (detail.isLoading || options.isLoading) {
    return <PageSkeleton kind="record" label={t('title')} />;
  }
  if (!detail.data) return <LoadError query={detail} title={errorText(detail.error)} />;
  if (!options.data) return <LoadError query={options} title={errorText(options.error)} />;
  const { float } = detail.data;
  const counted = totalOf(count);
  const difference = counted - BigInt(float.balancePaise);
  const needsReason = difference !== 0n;
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={`${float.code} · ${float.name}. ${t('subtitle')}`}
        back={{ href: `/staff/petty-cash/${floatId}`, label: c('backFloat') }}
      />
      <Card padding="md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            start.mutate({
              floatId,
              incomingPersonId: incoming,
              denominations: toDenominations(count),
              reason: reason.trim() || null,
            });
          }}
        >
          <Field label={t('incoming')} required>
            <Select
              aria-label={t('incoming')}
              value={incoming}
              onValueChange={setIncoming}
              options={options.data.custodians
                .filter((p) => p.id !== float.custodianPersonId)
                .map((p) => ({ value: p.id, label: p.name }))}
            />
          </Field>
          <CountFields count={count} onChange={setCount} />
          <Facts>
            <Fact label={d('book')} value={money(float.balancePaise)} testId="book" />
            <Fact label={d('counted')} value={money(counted)} testId="counted" />
            <Fact label={d('difference')} value={money(difference)} testId="difference" />
          </Facts>
          <Field
            label={needsReason ? d('reason') : t('note')}
            hint={needsReason ? d('reasonHint') : t('noteHint')}
            required={needsReason}
          >
            <Input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div>
            <Button
              type="submit"
              variant="primary"
              disabled={!incoming || (needsReason && reason.trim().length < 5)}
              loading={start.isPending}
            >
              {t('start')}
            </Button>
          </div>
        </form>
      </Card>
    </Page>
  );
}
