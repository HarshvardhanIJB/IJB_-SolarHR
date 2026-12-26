'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Page,
  PageHeader,
  PageSkeleton,
} from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useMoney } from '../loans/hooks';
import { STATE_TONE, useOpeningError, type OpeningRecord } from './hooks';
import { monthsText } from './months';
import { MonthsTable } from './months-table';
import { StatementDialog } from './statement-dialog';

/** One person's earlier months: every version, the one in use, and each month against the salary. */
export function OpeningPersonPage({ personId }: { personId: string }) {
  const t = useTranslations('openingPay.person');
  const fail = useOpeningError();
  const query = trpc.openingPay.person.useQuery({ personId }, { retry: false });
  if (query.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  if (query.isLoadingError)
    return (
      <Page>
        <LoadError query={query} title={fail(query.error)} />
      </Page>
    );
  return <Record data={query.data!} />;
}

function Record({ data }: { data: OpeningRecord }) {
  const t = useTranslations('openingPay.person');
  const ts = useTranslations('openingPay.state');
  const tl = useTranslations('openingPay.list');
  const money = useMoney();
  const [stating, setStating] = useState<string[] | null>(null);
  const behind = data.state === 'missing' || data.state === 'gap';
  const open = behind || data.state === 'confirm';
  return (
    <Page>
      <PageHeader
        title={data.name}
        subtitle={[data.employeeCode, data.taxYear ? t('subtitle', { year: data.taxYear }) : null]
          .filter(Boolean)
          .join(' · ')}
        back={{ href: '/staff/payroll/opening', label: t('back') }}
        meta={<Badge tone={STATE_TONE[data.state]}>{ts(data.state)}</Badge>}
        actions={
          open && data.canPrepare ? (
            <Button onClick={() => setStating([data.personId])}>{tl('noEarlierPay')}</Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4">
        {data.self && <Banner tone="info" title={t('own')} />}
        {data.confirm.length > 0 && (
          <Banner tone="warning" title={t('confirm', { months: monthsText(data.confirm) })}>
            {t('confirmText')}
          </Banner>
        )}
        {behind && data.missing.length > 0 && (
          <Banner
            tone={data.state === 'missing' ? 'negative' : 'warning'}
            title={t(data.state === 'missing' ? 'missing' : 'gap', {
              months: monthsText(data.missing),
            })}
          />
        )}
        <section aria-labelledby="versions" className="flex flex-col gap-3">
          <h2 id="versions" className="text-title-3">
            {t('versions')}
          </h2>
          {data.versions.length === 0 && <p className="text-callout text-text-2">{t('none')}</p>}
          {data.versions.map((v) => (
            <Card key={v.id} data-testid="opening-version" data-status={v.status}>
              <CardHeader
                title={
                  v.version === null
                    ? t(v.status === 'pending' ? 'pending' : 'rejected')
                    : t('version', { number: v.version })
                }
                subtitle={[
                  v.taxYear,
                  v.entityName,
                  v.preparedBy ? t('preparedBy', { name: v.preparedBy }) : null,
                  v.approvedBy ? t('approvedBy', { name: v.approvedBy }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              />
              <div className="flex flex-wrap items-center gap-2">
                {v.status === 'approved' && (
                  <Badge tone={v.inForce ? 'positive' : 'neutral'}>
                    {v.inForce ? t('inForce') : t('replaced')}
                  </Badge>
                )}
                {v.kind === 'no_earlier_pay' ? (
                  <span className="text-callout">{t('statement')}</span>
                ) : (
                  <span className="text-callout">
                    {t('taxable')} <span className="num">{money(v.taxable)}</span> · {t('tds')}{' '}
                    <span className="num">{money(v.tds)}</span>
                  </span>
                )}
                <Button asChild size="sm" variant="ghost">
                  <Link href={`/staff/payroll/opening/batches/${v.batchId}`}>{t('open')}</Link>
                </Button>
              </div>
              {v.note && <p className="mt-2 text-callout text-text-2">{v.note}</p>}
              {v.months.length > 0 && (
                <div className="mt-3">
                  <MonthsTable rows={v.months} label={t('version', { number: v.version ?? 0 })} />
                </div>
              )}
            </Card>
          ))}
          {data.canPrepare && data.versions.length > 0 && (
            <p className="text-callout text-text-2">{t('correct')}</p>
          )}
        </section>
      </div>
      <StatementDialog personIds={stating} onClose={() => setStating(null)} />
    </Page>
  );
}
