'use client';

import { Banner, Button, Card, Field, Input, Page, PageHeader, Skeleton, toast } from '@solarhr/ui';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { formatDay } from '../period-close/hooks';
import { PendingChanges } from './pending-changes';
import {
  CompanySectionNav,
  NoAccess,
  NoApproverNotice,
  SentBanner,
  forbidden,
  useCompanyErrorText,
} from './shared';

/**
 * Settings › Company › Overtime: whether the company uses overtime at all. Switching it is proposed
 * here and approved by a second person. While overtime is still open the page lists what to finish
 * first and offers nothing to send.
 */
export function OvertimeSettingPage() {
  const t = useTranslations('company.overtime');
  const tc = useTranslations('company.common');
  const locale = useLocale();
  const errorText = useCompanyErrorText();
  const utils = trpc.useUtils();
  const setting = trpc.company.overtime.get.useQuery(undefined, { retry: false });
  const changes = trpc.company.overtime.changes.useQuery(undefined, { retry: false });
  const propose = trpc.company.overtime.propose.useMutation();
  const [reason, setReason] = useState('');
  const [sent, setSent] = useState(false);

  if (forbidden(setting.error)) {
    return (
      <Page>
        <CompanySectionNav />
        <NoAccess />
      </Page>
    );
  }
  const data = setting.data;
  const send = (notUsed: boolean) =>
    propose.mutate(
      { notUsed, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      {
        onSuccess: () => {
          setSent(true);
          setReason('');
          void utils.company.invalidate();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <CompanySectionNav />
      {sent && <SentBanner onDismiss={() => setSent(false)} />}
      <NoApproverNotice />
      <PendingChanges
        changes={changes.data ?? []}
        onDecided={() => void utils.company.invalidate()}
      />
      {Boolean(setting.error) && (
        <LoadError query={{ refetch: setting.refetch }} title={tc('loadFailed')}>
          {errorText(setting.error)}
        </LoadError>
      )}
      {setting.isLoading ? (
        <Skeleton className="h-40" />
      ) : data ? (
        <Card>
          <p className="mb-2 text-body font-medium">{data.notUsed ? t('off') : t('on')}</p>
          <p className="mb-4 text-callout text-text-2">{t('law')}</p>
          {data.open.length > 0 && (
            <Banner tone="warning" title={t('openTitle')}>
              <ul className="list-disc pl-5" data-testid="overtime-open">
                {data.open.map((o) => (
                  <li key={`${o.kind}:${o.from}:${o.to}`}>
                    {t(o.kind, {
                      count: o.count,
                      from: formatDay(o.from, locale),
                      to: formatDay(o.to, locale),
                    })}
                  </li>
                ))}
              </ul>
            </Banner>
          )}
          {data.canChange && !data.pending && data.open.length === 0 && (
            <form
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                send(!data.notUsed);
              }}
            >
              <Field label={t('reason')}>
                <Input
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  aria-label={t('reason')}
                />
              </Field>
              <div>
                <Button variant="primary" type="submit" loading={propose.isPending}>
                  {data.notUsed ? t('proposeOn') : t('proposeOff')}
                </Button>
              </div>
            </form>
          )}
        </Card>
      ) : null}
    </Page>
  );
}
