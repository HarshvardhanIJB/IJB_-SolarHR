'use client';

import {
  Banner,
  Button,
  Card,
  Checkbox,
  Field,
  Input,
  MoneyInput,
  Page,
  PageHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, useFail, useMoney, usePettyAccess } from './hooks';
import { Fact, Facts } from './parts';

/** The limits petty cash works to. A change is asked here and approved by another person. */
export function SettingsPage() {
  const t = useTranslations('pettyCash.settings');
  const c = useTranslations('pettyCash.common');
  const money = useMoney();
  const access = usePettyAccess();
  const errorText = useErrorText();
  const fail = useFail();
  const settings = trpc.pettyCash.settings.get.useQuery(undefined, { retry: false });
  const [voucherLimit, setVoucherLimit] = useState<bigint | null>(null);
  const [variance, setVariance] = useState<bigint | null>(null);
  const [duplicate, setDuplicate] = useState<boolean | null>(null);
  const [days, setDays] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const propose = trpc.pettyCash.settings.propose.useMutation({
    onSuccess: () => {
      toast({ title: t('sent'), tone: 'positive' });
      setVoucherLimit(null);
      setVariance(null);
      setDuplicate(null);
      setDays(null);
      setReason('');
    },
    onError: fail,
  });
  const data = settings.data;
  return (
    <Page width="reading">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        back={{ href: '/staff/petty-cash', label: c('back') }}
      />
      {settings.isError && <LoadError query={settings} title={errorText(settings.error)} />}
      {!data ? (
        settings.isLoading && <Skeleton className="h-48" rounded="card" />
      ) : (
        <div className="flex flex-col gap-4">
          <Card padding="md">
            <Facts>
              <Fact
                label={t('voucherLimit')}
                value={money(data.voucherLimitPaise)}
                testId="voucher-limit"
              />
              <Fact label={t('varianceReview')} value={money(data.varianceReviewPaise)} />
              <Fact
                label={t('duplicate')}
                value={data.duplicateNeedsApproval ? t('yes') : t('no')}
              />
              <Fact label={t('backdate')} value={data.backdateLimitDays} testId="backdate-days" />
              {data.cashLimit && (
                <Fact label={t('cashLimit')} value={money(data.cashLimit.limitPaise)} />
              )}
            </Facts>
            {data.cashLimit && !data.cashLimit.verified && (
              <div className="mt-4">
                <Banner tone="warning" title={t('unverified')} />
              </div>
            )}
          </Card>
          {access.proposeSettings && (
            <Card padding="md">
              <h2 className="mb-3 text-headline">{t('change')}</h2>
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  propose.mutate({
                    voucherLimitPaise: String(voucherLimit ?? data.voucherLimitPaise),
                    varianceReviewPaise: String(variance ?? data.varianceReviewPaise),
                    duplicateNeedsApproval: duplicate ?? data.duplicateNeedsApproval,
                    // An empty field leaves the setting as it is.
                    backdateLimitDays: days ? Number(days) : data.backdateLimitDays,
                    reason,
                  });
                }}
              >
                <Field label={t('voucherLimit')}>
                  <MoneyInput
                    value={voucherLimit ?? BigInt(data.voucherLimitPaise)}
                    onValueChange={setVoucherLimit}
                  />
                </Field>
                <Field label={t('varianceReview')}>
                  <MoneyInput
                    value={variance ?? BigInt(data.varianceReviewPaise)}
                    onValueChange={setVariance}
                  />
                </Field>
                <Field label={t('backdate')}>
                  <Input
                    inputMode="numeric"
                    value={days ?? String(data.backdateLimitDays)}
                    maxLength={3}
                    onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))}
                  />
                </Field>
                <Checkbox
                  label={t('duplicate')}
                  checked={duplicate ?? data.duplicateNeedsApproval}
                  onCheckedChange={(value) => setDuplicate(value === true)}
                />
                <Field label={c('reason')} required>
                  <Input
                    value={reason}
                    maxLength={300}
                    onChange={(e) => setReason(e.target.value)}
                  />
                </Field>
                <div>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={reason.trim().length < 5}
                    loading={propose.isPending}
                  >
                    {t('send')}
                  </Button>
                </div>
              </form>
            </Card>
          )}
        </div>
      )}
    </Page>
  );
}
