'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
  toast,
} from '@solarhr/ui';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { mayCheckExemptions } from '../people/overtime-check-page';
import { OvertimeRulesCard } from './overtime-rules-card';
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
 * Settings › Company › Overtime: the class new joiners get, chosen by the company and approved by a
 * second person, with the way to HR's list of exempt people to check.
 */
export function OvertimeSettingPage() {
  const t = useTranslations('company.overtime');
  const tc = useTranslations('company.common');
  const errorText = useCompanyErrorText();
  const utils = trpc.useUtils();
  const { can, ready } = useCan();
  const setting = trpc.company.overtimeDefault.get.useQuery(undefined, { retry: false });
  const changes = trpc.company.overtimeDefault.changes.useQuery(undefined, { retry: false });
  const propose = trpc.company.overtimeDefault.propose.useMutation();
  const [value, setValue] = useState<'eligible' | 'exempt' | null>(null);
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
  const send = () =>
    value &&
    propose.mutate(
      { value, ...(reason.trim() ? { reason: reason.trim() } : {}) },
      {
        onSuccess: () => {
          setSent(true);
          setReason('');
          setValue(null);
          void utils.company.invalidate();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<CompanySectionNav inHeader />}
      />
      {sent && <SentBanner onDismiss={() => setSent(false)} />}
      <NoApproverNotice />
      {changes.isError && (
        <LoadError query={{ refetch: changes.refetch }} title={t('changesFailed')}>
          {errorText(changes.error)}
        </LoadError>
      )}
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
        <div className="flex flex-col gap-4">
          <Banner tone="info" title={t('decidesTitle')}>
            {t('decides')}
          </Banner>
          <Card>
            <CardHeader title={t('defaultTitle')} />
            <p className="mb-4 text-body" data-testid="overtime-default">
              {data.current ? t(data.current) : t('notChosen')}
            </p>
            {data.canChange && !data.pending && (
              <form
                className="flex flex-col gap-4"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  send();
                }}
              >
                <Field label={t('choose')}>
                  <Select
                    aria-label={t('choose')}
                    value={value ?? ''}
                    onValueChange={(v) => setValue(v as 'eligible' | 'exempt')}
                    options={(['eligible', 'exempt'] as const)
                      .filter((v) => v !== data.current)
                      .map((v) => ({ value: v, label: t(v) }))}
                  />
                </Field>
                <Field label={t('reason')}>
                  <Input
                    value={reason}
                    maxLength={500}
                    onChange={(e) => setReason(e.target.value)}
                    aria-label={t('reason')}
                  />
                </Field>
                <div>
                  <Button
                    variant="primary"
                    type="submit"
                    disabled={!value}
                    loading={propose.isPending}
                  >
                    {t('propose')}
                  </Button>
                </div>
              </form>
            )}
          </Card>
          <OvertimeRulesCard />
          <Card>
            <CardHeader title={t('checkTitle')} subtitle={t('checkNote')} />
            {mayCheckExemptions(can) ? (
              <Link
                href="/staff/people/overtime-check"
                className="text-callout text-accent-ink underline underline-offset-4"
              >
                {t('openCheck')}
              </Link>
            ) : (
              ready && <p className="text-callout text-text-2">{t('noPayAccess')}</p>
            )}
          </Card>
        </div>
      ) : null}
    </Page>
  );
}
