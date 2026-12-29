'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Skeleton,
  toast,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import type { RouterOutputs } from '../org/hooks';
import { PendingChanges } from './pending-changes';
import {
  CompanySectionNav,
  NoAccess,
  NoApproverNotice,
  SentBanner,
  forbidden,
  useCompanyErrorText,
} from './shared';

type Limit = RouterOutputs['company']['limits']['list'][number];

/** One limit: what the route does now, and a proposal that a second person approves. */
function LimitCard({ limit, onSent }: { limit: Limit; onSent: () => void }) {
  const t = useTranslations('company.limits');
  const ts = useTranslations(`company.limits.slots.${limit.slot}` as never) as (
    key: string,
    values?: Record<string, number>,
  ) => string;
  const tc = useTranslations('company.common');
  const errorText = useCompanyErrorText();
  const propose = trpc.company.limits.propose.useMutation();
  const [text, setText] = useState(limit.value === null ? '' : String(limit.value));
  const [touched, setTouched] = useState(false);
  const n = Number(text);
  const valid = text.trim() !== '' && Number.isInteger(n) && n >= limit.min && n <= limit.max;
  const unchanged = limit.value !== null && n === limit.value;

  const submit = () => {
    setTouched(true);
    if (!valid || unchanged) return;
    propose.mutate(
      { slot: limit.slot, value: n },
      {
        onSuccess: () => {
          toast({ title: tc('sentTitle'), tone: 'positive' });
          onSent();
        },
        onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
      },
    );
  };

  return (
    <Card>
      <CardHeader
        title={ts('title')}
        subtitle={limit.workflowName}
        action={limit.pending ? <Badge tone="warning">{tc('pendingApproval')}</Badge> : undefined}
      />
      <p className="mb-4 text-body">
        {limit.value === null ? ts('none') : ts('now', { n: limit.value })}
      </p>
      {limit.pending ? (
        <Banner
          tone="info"
          title={
            limit.pending.value === null
              ? t('proposedUnset')
              : t('proposed', { n: limit.pending.value })
          }
        >
          {t('oldKept')}
        </Banner>
      ) : (
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <Field
            label={ts('field')}
            required
            hint={ts('unit')}
            {...(touched && !valid ? { error: tc('required') } : {})}
          >
            <Input
              value={text}
              inputMode="numeric"
              onChange={(e) => setText(e.target.value)}
              aria-label={ts('field')}
            />
          </Field>
          {valid && !unchanged && (
            <div role="status" className="rounded-card bg-surface-2 p-3 text-body">
              <p className="text-callout text-text-2">{t('willDo')}</p>
              <p>{ts('will', { n })}</p>
              <p className="mt-1 text-callout text-text-2">{t('oldKept')}</p>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="primary" type="submit" loading={propose.isPending}>
              {t('propose')}
            </Button>
            {limit.value !== null && (
              <Button
                loading={propose.isPending}
                onClick={() =>
                  propose.mutate(
                    { slot: limit.slot, value: null },
                    {
                      onSuccess: () => {
                        toast({ title: tc('sentTitle'), tone: 'positive' });
                        onSent();
                      },
                      onError: (e) => toast({ title: errorText(e), tone: 'negative' }),
                    },
                  )
                }
              >
                {t('unset')}
              </Button>
            )}
          </div>
          {limit.value !== null && <p className="text-callout text-text-2">{t('unsetNote')}</p>}
        </form>
      )}
    </Card>
  );
}

/** Settings › Company › Limits in approval routes: the limits the shipped routes had, to be set by the company. */
export function ApprovalLimitsPage() {
  const t = useTranslations('company.limits');
  const tc = useTranslations('company.common');
  const errorText = useCompanyErrorText();
  const utils = trpc.useUtils();
  const list = trpc.company.limits.list.useQuery(undefined, { retry: false });
  const changes = trpc.company.limits.changes.useQuery(undefined, { retry: false });
  const [sent, setSent] = useState(false);

  if (forbidden(list.error)) {
    return (
      <Page>
        <CompanySectionNav />
        <NoAccess />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        tabs={<CompanySectionNav inHeader />}
      />
      {sent && <SentBanner onDismiss={() => setSent(false)} />}
      <NoApproverNotice />
      <PendingChanges
        changes={changes.data ?? []}
        onDecided={() => void utils.company.invalidate()}
      />
      {Boolean(list.error) && (
        <LoadError query={{ refetch: list.refetch }} title={tc('loadFailed')}>
          {errorText(list.error)}
        </LoadError>
      )}
      {list.isLoading ? (
        <Skeleton className="h-40" />
      ) : (list.data ?? []).length === 0 && !list.error ? (
        <Card>
          <EmptyState illustration="done" title={t('empty')} description={t('emptyBody')} />
        </Card>
      ) : (
        <div className="flex flex-col gap-6">
          {(list.data ?? []).map((limit) => (
            <LimitCard
              key={`${limit.slot}:${limit.value ?? 'none'}:${limit.pending?.id ?? ''}`}
              limit={limit}
              onSent={() => {
                setSent(true);
                void utils.company.invalidate();
              }}
            />
          ))}
        </div>
      )}
    </Page>
  );
}
