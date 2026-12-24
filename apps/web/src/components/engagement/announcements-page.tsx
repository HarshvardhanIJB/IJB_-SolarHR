'use client';

import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  Page,
  PageHeader,
  PageSkeleton,
  formatDate,
} from '@solarhr/ui';
import { Pin } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { PolicyList } from '../joining/policy-list';
import { LoadError } from '../load-error';
import { useErrorText } from './hooks';

/** What is for me now, and the policies I have been asked to sign. */
export function AnnouncementsPage() {
  const t = useTranslations('engagement.announcements');
  const tc = useTranslations('engagement.common');
  const errorText = useErrorText();
  const mine = trpc.engagement.announcements.mine.useQuery(undefined, { retry: false });
  return (
    <Page width="reading">
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {mine.isError && (
        <div className="mb-4">
          <LoadError query={mine} title={tc('loadFailed')}>
            {errorText(mine.error)}
          </LoadError>
        </div>
      )}
      {!mine.data ? (
        mine.isLoadingError ? null : (
          <PageSkeleton kind="record" label={tc('loading')} />
        )
      ) : mine.data.length === 0 ? (
        <EmptyState illustration="inbox" title={t('empty')} description={t('emptyBody')} />
      ) : (
        <ul className="flex flex-col gap-3">
          {mine.data.map((a) => (
            <Card as="li" key={a.id} data-testid="announcement-row">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/staff/announcements/${a.id}`}
                    className="rounded-xs text-headline hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {a.title}
                  </Link>
                  <p className="text-callout text-text-2">
                    {formatDate(a.publishOn, 'en-IN', 'long')}
                  </p>
                </div>
                {a.pinned && (
                  <Badge icon={<Pin aria-hidden="true" />} tone="accent">
                    {t('pinned')}
                  </Badge>
                )}
                {a.mustAcknowledge &&
                  (a.acknowledgedOn ? (
                    <Badge tone="positive">
                      {t('acknowledged', { date: formatDate(a.acknowledgedOn, 'en-IN', 'short') })}
                    </Badge>
                  ) : (
                    <Badge tone="warning">
                      {t('toAcknowledge')}
                      {a.ackDueOn &&
                        ` ${t('due', { date: formatDate(a.ackDueOn, 'en-IN', 'short') })}`}
                    </Badge>
                  ))}
                {!a.mustAcknowledge && !a.read && <Badge tone="accent">{t('new')}</Badge>}
              </div>
            </Card>
          ))}
        </ul>
      )}
      <MyPolicies />
    </Page>
  );
}

/** The same list and signing as on the Company page; absent for a login with no person record. */
function MyPolicies() {
  const t = useTranslations('engagement.announcements');
  const utils = trpc.useUtils();
  const mine = trpc.joining.me.policies.useQuery(undefined, { retry: false });
  if (!mine.data || mine.data.policies.length === 0) return null;
  return (
    <Card className="mt-6" data-testid="my-policies">
      <CardHeader title={t('policies')} />
      <PolicyList
        policies={mine.data.policies}
        onChanged={() => {
          void utils.joining.invalidate();
          void utils.home.invalidate();
        }}
      />
    </Card>
  );
}
