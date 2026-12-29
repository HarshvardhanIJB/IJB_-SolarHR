'use client';

import {
  Badge,
  Banner,
  Button,
  CollectionPage,
  DataTable,
  EmptyState,
  LoadingRegion,
  SkeletonTable,
  createDataTableColumns,
  type DataTableColumn,
} from '@solarhr/ui';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { messageKey, type RuleSummary } from './hooks';
import { AutomationNav } from './section-nav';

const hrefOf = (id: string) => `/staff/settings/automation/${id}`;
const col = createDataTableColumns<RuleSummary>();

/** Whether it runs, then whatever needs someone. */
function RuleState({ rule }: { rule: RuleSummary }) {
  const t = useTranslations('automation');
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone={rule.enabled ? 'positive' : 'neutral'}>
        {t(rule.enabled ? 'list.on' : 'list.off')}
      </Badge>
      {rule.latestStatus === 'pending' && <Badge tone="warning">{t('list.waiting')}</Badge>}
      {rule.latestStatus === 'sent_back' && <Badge tone="warning">{t('list.sentBack')}</Badge>}
      {rule.latestStatus === 'rejected' && <Badge tone="negative">{t('list.rejected')}</Badge>}
      {rule.lastErrorCode && <Badge tone="negative">{t('list.problem')}</Badge>}
      {rule.troubleCode && (
        <Badge tone="negative">{t(`troubles.short.${rule.troubleCode}` as never)}</Badge>
      )}
    </span>
  );
}

function RulesTable({ rules }: { rules: RuleSummary[] }) {
  const t = useTranslations('automation');
  const router = useRouter();
  const columns = useMemo(() => {
    const when = (r: RuleSummary) =>
      r.trigger ? t(`triggers.${messageKey(r.trigger)}` as never) : '';
    const does = (r: RuleSummary) =>
      r.actionKinds.map((kind) => t(`actions.${kind}` as never)).join(', ');
    return [
      col.accessor('name', {
        id: 'name',
        header: t('list.columns.name'),
        meta: { label: t('list.columns.name'), primary: true },
        cell: (info) => (
          <Link
            href={hrefOf(info.row.original.id)}
            onClick={(e) => e.stopPropagation()}
            className="block min-w-40 max-w-80 whitespace-normal break-words rounded-control py-1 font-medium text-text hover:underline"
            data-testid="rule-row"
          >
            {info.getValue()}
          </Link>
        ),
      }),
      col.accessor((r) => t(r.enabled ? 'list.on' : 'list.off'), {
        id: 'state',
        header: t('list.columns.state'),
        meta: { label: t('list.columns.state') },
        cell: (info) => <RuleState rule={info.row.original} />,
      }),
      col.accessor(when, {
        id: 'when',
        header: t('list.columns.when'),
        meta: { label: t('list.columns.when') },
      }),
      col.accessor(does, {
        id: 'does',
        header: t('list.columns.does'),
        meta: { label: t('list.columns.does') },
      }),
      col.accessor('runsLast30Days', {
        id: 'runs',
        header: t('list.columns.runs'),
        meta: { label: t('list.columns.runs'), align: 'right' },
        cell: (info) => <span className="num">{info.getValue()}</span>,
      }),
      col.accessor('ownerName', {
        id: 'owner',
        header: t('list.columns.owner'),
        meta: { label: t('list.columns.owner') },
      }),
    ] as DataTableColumn<RuleSummary>[];
  }, [t]);

  return (
    <DataTable<RuleSummary>
      data={rules}
      columns={columns}
      getRowId={(r) => r.id}
      label={t('list.title')}
      selectable={false}
      rowHref={(r) => hrefOf(r.id)}
      onRowOpen={(r) => router.push(hrefOf(r.id))}
      renderMobileRow={(r) => (
        <span className="flex flex-col gap-1.5" data-testid="rule-row">
          <span className="min-w-0 break-words text-body font-medium text-text">{r.name}</span>
          <RuleState rule={r} />
          <span className="text-callout text-text-2">
            {r.trigger ? t(`triggers.${messageKey(r.trigger)}` as never) : ''}
            {r.actionKinds.map((kind) => ` · ${t(`actions.${kind}` as never)}`).join('')}
          </span>
          <span className="text-callout text-text-2">
            {t('list.runs', { count: r.runsLast30Days })} · {t('list.owner', { name: r.ownerName })}
          </span>
        </span>
      )}
    />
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
    if (target) router.replace(hrefOf(target));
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
          actions: manage ? newRule : undefined,
          tabs: <AutomationNav />,
        }}
        table={
          rules.isError && !rules.data ? (
            <LoadError query={rules} title={t('errorTitle')} />
          ) : list && list.length === 0 ? (
            <EmptyState
              illustration={false}
              title={t('emptyTitle')}
              description={t('emptyText')}
              action={manage ? newRule : undefined}
            />
          ) : list ? (
            <RulesTable rules={list} />
          ) : (
            <LoadingRegion label={t('loading')}>
              <SkeletonTable rows={5} />
            </LoadingRegion>
          )
        }
        above={waiting && list && !target ? <Banner tone="info" title={t('waiting')} /> : undefined}
      />
    </div>
  );
}
