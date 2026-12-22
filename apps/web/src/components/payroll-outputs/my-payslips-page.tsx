'use client';

import {
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  Page,
  PageHeader,
  Skeleton,
  formatMoney,
  toast,
} from '@solarhr/ui';
import { Download, FileText } from 'lucide-react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { MyStatements } from '../settlements/my-statements';
import { LoadError } from '../load-error';
import { saveLink, useDayLabel, useErrorText, useMonthLabel, useOutputsAccess } from './hooks';

/** The signed-in person's own payslips, newest month first: open one, or download it. Never anyone else's. */
export function MyPayslipsPage() {
  const t = useTranslations('payrollOutputs.me');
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
    <Page width="content">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <MyStatements />
      {list.isLoading && <Skeleton className="h-48" rounded="card" />}
      {list.isError && <LoadError query={list} title={errorText(list.error)} />}
      {access.ready && !access.own && <Banner tone="info" title={t('noRight')} />}
      {list.data && list.data.length === 0 && (
        <EmptyState illustration="documents" title={t('emptyTitle')} description={t('emptyText')} />
      )}
      {list.data && list.data.length > 0 && (
        <ul className="flex flex-col gap-3" data-testid="my-payslips">
          {list.data.map((slip) => (
            <li key={slip.id}>
              <Card padding="md" data-testid="my-payslip" data-month={slip.month}>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                  <Link
                    href={slip.link}
                    className="flex min-w-0 flex-1 basis-60 items-center gap-3 outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
                  >
                    <span className="grid size-10 shrink-0 place-items-center rounded-control bg-accent-soft text-accent-ink">
                      <FileText aria-hidden="true" className="size-5" />
                    </span>
                    <span className="min-w-0">
                      <span className="block text-headline">{month(slip.month, true)}</span>
                      <span className="block text-callout text-text-2">
                        {t('paidOn', { date: day(slip.payDate) })}
                      </span>
                    </span>
                  </Link>
                  {(slip.afterExit || slip.kind !== 'regular') && (
                    <Badge tone="neutral" icon={false}>
                      {t(slip.afterExit ? 'kind.paymentAdvice' : `kind.${slip.kind}`)}
                    </Badge>
                  )}
                  <span className="num text-right" title={t('net')}>
                    <span className="block text-headline">
                      {formatMoney(BigInt(slip.net), { paise: 'always' })}
                    </span>
                    <span className="block text-caption text-text-2">{t('net')}</span>
                  </span>
                  <Button
                    leading={<Download />}
                    loading={download.isPending && download.variables?.slipId === slip.id}
                    onClick={() => download.mutate({ slipId: slip.id })}
                    aria-label={t(slip.afterExit ? 'downloadAdviceFor' : 'downloadFor', {
                      month: month(slip.month, true),
                    })}
                  >
                    {t('download')}
                  </Button>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
