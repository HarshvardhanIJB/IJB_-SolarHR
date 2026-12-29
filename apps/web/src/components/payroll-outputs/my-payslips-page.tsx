'use client';

import {
  Badge,
  Banner,
  Card,
  EmptyState,
  IconButton,
  LoadingRegion,
  Page,
  PageHeader,
  SkeletonRow,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { Download } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { MyStatements } from '../settlements/my-statements';
import { LoadError } from '../load-error';
import { saveLink, useDayLabel, useErrorText, useMonthLabel, useOutputsAccess } from './hooks';

/** The signed-in person's own payslips, newest month first: open one, or download it. Never anyone else's. */
export function MyPayslipsPage() {
  const t = useTranslations('payrollOutputs.me');
  const ta = useTranslations('app');
  const errorText = useErrorText();
  const month = useMonthLabel();
  const day = useDayLabel();
  const access = useOutputsAccess();
  const list = trpc.payrollOutputs.slips.mine.useQuery(undefined, { retry: false });
  const download = trpc.payrollOutputs.slips.download.useMutation({
    onSuccess: (link) => saveLink(link.url, link.fileName),
    onError: (error) => toast({ title: errorText(error), tone: 'negative' }),
  });
  return (
    <Page width="reading" register="personal">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <MyStatements />
      {list.isLoading && (
        <LoadingRegion label={ta('loading')}>
          <Card padding="none" className="px-4">
            <SkeletonRow />
            <SkeletonRow />
            <SkeletonRow />
          </Card>
        </LoadingRegion>
      )}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {access.ready && !access.own && <Banner tone="info" title={t('noRight')} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {list.data && list.data.length > 0 && (
        <Card padding="none">
          <ul className="divide-y divide-border" data-testid="my-payslips">
            {list.data.map((slip) => (
              <li
                key={slip.id}
                className="flex items-center gap-2 py-2 pl-4 pr-2"
                data-testid="my-payslip"
                data-month={slip.month}
              >
                <Link
                  href={slip.link}
                  className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-3 rounded-control py-1"
                >
                  <span className="min-w-0">
                    <span className="block text-headline">{month(slip.month, true)}</span>
                    <span className="block text-callout text-text-2">
                      {t('paidOn', { date: day(slip.payDate) })}
                    </span>
                    {(slip.afterExit || slip.kind !== 'regular') && (
                      <Badge tone="neutral" icon={false}>
                        {t(slip.afterExit ? 'kind.paymentAdvice' : `kind.${slip.kind}`)}
                      </Badge>
                    )}
                  </span>
                  <span className="num shrink-0 text-right font-semibold">
                    <span className="sr-only">{t('net')} </span>
                    {formatMoney(BigInt(slip.net), { paise: 'always' })}
                  </span>
                </Link>
                <IconButton
                  icon={<Download />}
                  loading={download.isPending && download.variables?.slipId === slip.id}
                  onClick={() => download.mutate({ slipId: slip.id })}
                  label={t(slip.afterExit ? 'downloadAdviceFor' : 'downloadFor', {
                    month: month(slip.month, true),
                  })}
                />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Page>
  );
}
