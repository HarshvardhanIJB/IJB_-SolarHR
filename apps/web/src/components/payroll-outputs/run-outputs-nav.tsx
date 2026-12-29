'use client';

import { Banner, Skeleton, cn } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { usePollEvery } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useErrorText, useOutputsAccess } from './hooks';

/**
 * The outputs of a locked run, one tab row of links: payslips, register, bank files and payment status,
 * journal. `inHeader` when it is the page header's own tab row, which brings the line and the space.
 */
export function RunOutputsNav({ runId, inHeader = false }: { runId: string; inHeader?: boolean }) {
  const t = useTranslations('payrollOutputs.runNav');
  const pathname = usePathname();
  const access = useOutputsAccess();
  const base = `/staff/payroll/runs/${runId}`;
  const items = [
    { id: 'run', href: base, show: true, exact: true },
    { id: 'payslips', href: `${base}/payslips`, show: access.slips, exact: false },
    { id: 'register', href: `${base}/register`, show: access.register, exact: false },
    { id: 'bank', href: `${base}/bank`, show: access.bankRead, exact: false },
    { id: 'journal', href: `${base}/journal`, show: access.journal, exact: false },
  ].filter((item) => item.show);
  // The header keeps the row's height while it is not known yet what the person may open.
  if (inHeader && !access.ready) return <div aria-hidden="true" className="h-[40px]" />;
  if (items.length < 2) return null;
  return (
    <nav
      aria-label={t('label')}
      className={cn(
        'scrollbar-none flex gap-1 overflow-x-auto',
        !inHeader && 'mb-6 border-b border-border',
      )}
      data-testid="outputs-nav"
    >
      {items.map((item) => {
        const active = item.exact ? pathname === item.href : pathname.startsWith(item.href);
        return (
          <Link
            key={item.id}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative inline-flex h-[40px] shrink-0 items-center whitespace-nowrap rounded-control px-2.5 text-body transition-colors focus-visible:-outline-offset-2',
              active
                ? 'font-medium text-text after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-signal'
                : 'text-text-2 hover:text-text',
            )}
          >
            {t(item.id as 'run')}
          </Link>
        );
      })}
    </nav>
  );
}

/**
 * What a page of a run's outputs shows while the worker is still making them (or when it could not):
 * children render only when the run's register and slips exist. `loading` is the page's own shape while
 * that is being asked.
 */
export function WhenOutputsReady({
  runId,
  loading,
  children,
}: {
  runId: string;
  loading?: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations('payrollOutputs.state');
  const errorText = useErrorText();
  const poll = usePollEvery(2000);
  const status = trpc.payrollOutputs.outputs.status.useQuery(
    { runId },
    {
      retry: false,
      refetchInterval: (query) => {
        const s = query.state.data?.status;
        return s === 'queued' || s === 'running' || s === 'not_locked' ? poll : false;
      },
    },
  );
  if (status.isLoading) return loading ?? <Skeleton className="h-64" rounded="card" />;
  if (status.isLoadingError) return <LoadError query={status} title={errorText(status.error)} />;
  const s = status.data!;
  // A refresh that failed leaves what was on screen with the error above it.
  const failed = status.isError ? (
    <div className="mb-4">
      <LoadError query={status} title={errorText(status.error)} />
    </div>
  ) : null;
  if (s.status === 'failed')
    return (
      <>
        {failed}
        <Banner tone="negative" title={t('failedTitle')}>
          {t(
            `failed.${s.errorCode === 'TOTALS_MISMATCH' ? 'TOTALS_MISMATCH' : 'GENERATION_FAILED'}`,
          )}
        </Banner>
      </>
    );
  if (s.status !== 'ready')
    return (
      <div data-testid="outputs-preparing" className="flex flex-col gap-4">
        {failed}
        <Banner
          tone="info"
          title={s.status === 'not_locked' ? t('notLockedTitle') : t('preparingTitle')}
        >
          {s.status === 'not_locked' ? t('notLockedText') : t('preparingText')}
        </Banner>
        <Skeleton className="h-48" rounded="card" />
      </div>
    );
  // Ready, but a slip of released held pay is still waiting for its held month's register row.
  if (s.errorCode === 'RELEASE_SLIP_WAITING')
    return (
      <div className="flex flex-col gap-4">
        {failed}
        <div data-testid="release-slip-waiting">
          <Banner tone="warning" title={t('releaseWaitingTitle')}>
            {t('failed.RELEASE_SLIP_WAITING')}
          </Banner>
        </div>
        {children}
      </div>
    );
  return (
    <>
      {failed}
      {children}
    </>
  );
}
