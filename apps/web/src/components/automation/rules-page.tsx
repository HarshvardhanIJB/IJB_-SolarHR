'use client';

import { Badge, Banner, Button, Card, CollectionPage, EmptyState, Skeleton } from '@solarhr/ui';
import { Plus, Webhook } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { messageKey, type RuleSummary } from './hooks';

function RuleRow({ rule }: { rule: RuleSummary }) {
  const t = useTranslations('automation');
  return (
    <li>
      <Link
        href={`/staff/settings/automation/${rule.id}`}
        className="block rounded-card focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-accent-soft"
        data-testid="rule-row"
      >
        <Card interactive className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words text-body font-medium text-text">{rule.name}</span>
            <span className="flex flex-wrap items-center gap-2">
              <Badge tone={rule.enabled ? 'positive' : 'neutral'}>
                {t(rule.enabled ? 'list.on' : 'list.off')}
              </Badge>
              {rule.latestStatus === 'pending' && <Badge tone="warning">{t('list.waiting')}</Badge>}
              {rule.latestStatus === 'sent_back' && (
                <Badge tone="warning">{t('list.sentBack')}</Badge>
              )}
              {rule.latestStatus === 'rejected' && (
                <Badge tone="negative">{t('list.rejected')}</Badge>
              )}
              {rule.lastErrorCode && <Badge tone="negative">{t('list.problem')}</Badge>}
              {rule.troubleCode && (
                <Badge tone="negative">{t(`troubles.short.${rule.troubleCode}` as never)}</Badge>
              )}
            </span>
          </div>
          <p className="text-callout text-text-2">
            {rule.trigger ? t(`triggers.${messageKey(rule.trigger)}` as never) : ''}
            {rule.actionKinds.map((kind) => ` · ${t(`actions.${kind}` as never)}`).join('')}
          </p>
          <p className="text-callout text-text-2">
            {t('list.runs', { count: rule.runsLast30Days })} ·{' '}
            {t('list.owner', { name: rule.ownerName })}
          </p>
        </Card>
      </Link>
    </li>
  );
}

/** Every rule, what it watches and whether it is running. */
export function RulesPage() {
  const t = useTranslations('automation.list');
  const router = useRouter();
  const waiting = useSearchParams().get('waiting');
  const rules = trpc.automation.rules.list.useQuery(undefined, { retry: false });
  const list = rules.data?.rules;
  const manage = rules.data?.can.manage ?? false;

  // An approval names the version: open the rule it belongs to.
  const target = waiting ? list?.find((r) => r.latestVersionId === waiting)?.id : undefined;
  useEffect(() => {
    if (target) router.replace(`/staff/settings/automation/${target}`);
  }, [target, router]);

  const newRule = (
    <Button variant="primary" asChild>
      <Link href="/staff/settings/automation/new" data-testid="rule-new">
        <Plus aria-hidden="true" />
        {t('new')}
      </Link>
    </Button>
  );

  return (
    <div data-testid="automation-page">
      <CollectionPage
        header={{
          title: t('title'),
          subtitle: t('subtitle'),
          actions: (
            <>
              <Button asChild>
                <Link href="/staff/settings/automation/webhooks" data-testid="rule-addresses">
                  <Webhook aria-hidden="true" />
                  {t('addresses')}
                </Link>
              </Button>
              {manage && newRule}
            </>
          ),
        }}
        table={
          rules.isError && !rules.data ? (
            <LoadError query={rules} title={t('errorTitle')} />
          ) : !list ? (
            <div role="status" aria-busy="true" className="flex flex-col gap-3">
              <Skeleton className="h-24" rounded="card" />
              <Skeleton className="h-24" rounded="card" />
              <Skeleton className="h-24" rounded="card" />
            </div>
          ) : list.length === 0 ? (
            <EmptyState
              illustration="inbox"
              title={t('emptyTitle')}
              description={t('emptyText')}
              action={manage ? newRule : undefined}
            />
          ) : (
            <ul className="flex flex-col gap-3">
              {list.map((rule) => (
                <RuleRow key={rule.id} rule={rule} />
              ))}
            </ul>
          )
        }
        above={waiting && list && !target ? <Banner tone="info" title={t('waiting')} /> : undefined}
      />
    </div>
  );
}
