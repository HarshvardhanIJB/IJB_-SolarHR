'use client';

import { Card, CardHeader } from '@solarhr/ui';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { dayText, useBenefitAccess } from './hooks';

/**
 * Home's insurance card, loaded on its own: an enrolment window open to me, and for the benefits
 * administrator the members whose ESI answer waits for a decision. Nothing when there is neither.
 */
export function BenefitsHomeCard() {
  const t = useTranslations('benefits.home');
  const access = useBenefitAccess();
  const windows = trpc.benefits.mine.home.useQuery(undefined, {
    enabled: access.own,
    retry: false,
  });
  const reviews = trpc.benefits.reviews.list.useQuery(undefined, {
    enabled: access.manage,
    retry: false,
  });
  const failed = [windows, reviews].filter((query) => query.isError);
  const open = windows.data ?? [];
  const changed = reviews.data?.length ?? 0;
  if (open.length === 0 && changed === 0 && failed.length === 0) return null;
  return (
    <Card as="section" data-testid="home-benefits">
      <CardHeader title={t('title')} />
      {failed.map((query, i) => (
        <LoadError key={i} query={query} />
      ))}
      <ul className="flex flex-col gap-2">
        {open.map((w) => (
          <li key={w.policyId}>
            <Link href="/staff/me/benefits" className="text-callout text-accent-ink underline">
              {t('enrol', { policy: w.policyName, date: dayText(w.closesOn) })}
            </Link>
          </li>
        ))}
        {changed > 0 && (
          <li>
            <Link href="/staff/benefits/members" className="text-callout text-accent-ink underline">
              {t('esi', { count: changed })}
            </Link>
          </li>
        )}
      </ul>
    </Card>
  );
}
