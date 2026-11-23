'use client';

import { Badge, Button, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { STATUS_TONE, useRunAccess, useRunTitle } from './hooks';

/** On a closed attendance period: the pay runs that read it, with a way in. Shown only to people who may see runs. */
export function PayrollRunLinks({ periodId }: { periodId: string }) {
  const t = useTranslations('payrollRun.periodLink');
  const ts = useTranslations('payrollRun.status');
  const access = useRunAccess();
  const title = useRunTitle();
  const runs = trpc.payrollRun.runs.forPeriod.useQuery(
    { periodId },
    { enabled: access.read, retry: false },
  );
  if (!runs.data || runs.data.length === 0) return null;
  return (
    <section
      aria-labelledby="payroll-link-heading"
      className="flex flex-col gap-3"
      data-testid="payroll-runs"
    >
      <div>
        <h2 id="payroll-link-heading" className="text-title-3">
          {t('title')}
        </h2>
        <p className="text-callout text-text-2">{t('text')}</p>
      </div>
      <ul className="flex flex-col gap-2">
        {runs.data.map((run) => (
          <li key={run.id}>
            <Card padding="sm" className="flex flex-wrap items-center gap-3">
              <span className="min-w-0 basis-full text-headline sm:basis-0 sm:flex-1">
                {title({ ...run })}
              </span>
              <Badge tone={STATUS_TONE[run.status]}>{ts(run.status)}</Badge>
              <Button asChild size="sm">
                <Link href={`/staff/payroll/runs/${run.id}`}>{t('open')}</Link>
              </Button>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}
