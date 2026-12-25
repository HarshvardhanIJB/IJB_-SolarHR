'use client';

import { Button, Card } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { dayText } from '../loans/hooks';

/**
 * Tax on the home page, asked in a request of its own: an open window, proofs sent back, and for
 * payroll how many people's proofs wait. Nothing is drawn when there is nothing to do, or when the
 * request fails (the page behind it says why).
 */
export function TaxHomeCard() {
  const t = useTranslations('taxDeclarations.home');
  const query = trpc.taxDeclarations.home.useQuery(undefined, { retry: false, staleTime: 30_000 });
  const data = query.data;
  if (!data || (!data.declare && !data.rejected && data.toVerify === null)) return null;
  const rows: { key: string; text: string; href: string }[] = [];
  if (data.declare)
    rows.push({
      key: 'declare',
      text: data.declare.submitted
        ? t('declared', { year: data.declare.taxYear, date: dayText(data.declare.closes) })
        : t('declare', { year: data.declare.taxYear, date: dayText(data.declare.closes) }),
      href: `/staff/me/tax?year=${data.declare.taxYear}`,
    });
  if (data.rejected)
    rows.push({
      key: 'rejected',
      text: t('rejected', { count: data.rejected.count }),
      href: `/staff/me/tax?year=${data.rejected.taxYear}`,
    });
  if (data.toVerify !== null)
    rows.push({
      key: 'verify',
      text: t('toVerify', { count: data.toVerify }),
      href: '/staff/tax/verify',
    });
  return (
    <Card padding="md" data-testid="home-tax">
      <h2 className="text-headline">{t('title')}</h2>
      <ul className="mt-2 flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-callout">{row.text}</span>
            <Button asChild size="sm">
              <Link href={row.href}>{t('open')}</Link>
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}
