'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  EmptyState,
  GradePill,
  Page,
  PageSkeleton,
  RecordPage,
  SharedElement,
  TabPanel,
  sharedName,
} from '@solarhr/ui';
import { CheckCircle2 } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { trpc } from '../../trpc/client';
import { failedToLoad } from '../../lib/load-error-kind';
import { LoadError } from '../load-error';
import { PayTab } from '../compensation/pay-tab';
import { useCan } from '../org/hooks';
import { NoAccess } from '../org/no-access';
import { ActivityTab } from './activity-tab';
import { DocumentsTab } from './documents-tab';
import { IdentifiersTab } from './identifiers-tab';
import { JoiningLinks } from '../joining/entry';
import { JobTab } from './job-tab';
import { ProfileTab } from './profile-tab';
import type { FullProfile } from './hooks';

const statusTone = {
  active: 'positive',
  joining: 'neutral',
  exited: 'neutral',
  no_employment: 'neutral',
} as const;

/**
 * Employee record: a strong header, then Profile, Job and career, Identifiers and bank, Documents
 * and Activity. What shows depends on the viewer's access: a manager's reduced view has the job
 * facts only. `own` is a person reading their own record at /staff/me (read-only here).
 */
export function PersonRecord({
  personId,
  own = false,
  initialTab,
}: {
  personId: string;
  own?: boolean;
  /** A tab to open first (from `?tab=`); ignored when the viewer has no such tab. */
  initialTab?: string;
}) {
  const t = useTranslations('people.record');
  const tm = useTranslations('people.items');
  const td = useTranslations('people.directory');
  const tpay = useTranslations('compensation.pay');
  const { can } = useCan();
  const profile = trpc.people.profile.get.useQuery({ personId }, { retry: false });
  const completeness = trpc.people.profile.completeness.useQuery(
    { personId },
    { retry: false, enabled: profile.data?.level === 'full' },
  );
  const backHref = own ? '/staff' : '/staff/people';

  if (profile.isLoading) return <PageSkeleton kind="record" label={t('loading')} />;
  // A failed first load is neither "not found" nor "no access": say so, with a retry.
  if (failedToLoad(profile))
    return (
      <Page>
        <LoadError query={profile} />
      </Page>
    );
  if (profile.isLoadingError || !profile.data) {
    const forbidden = profile.error?.data?.code === 'FORBIDDEN';
    return (
      <Page>
        {forbidden ? (
          <NoAccess />
        ) : (
          <Card>
            <EmptyState
              illustration="search"
              title={t('notFoundTitle')}
              description={t('notFoundBody')}
              action={
                <Button asChild>
                  <Link href={backHref}>{t('back')}</Link>
                </Button>
              }
            />
          </Card>
        )}
      </Page>
    );
  }

  const data = profile.data;
  const s = data.summary;
  const full = data.level === 'full';
  const access = data.access;
  const showPay = full && s.employmentId !== null && can('compensation.pay.read');
  const tabs = [
    { value: 'profile', label: t('tabs.profile') },
    { value: 'job', label: t('tabs.job') },
    ...(full && (access.identifiers || access.bank)
      ? [{ value: 'identifiers', label: t('tabs.identifiers') }]
      : []),
    ...(showPay ? [{ value: 'pay', label: tpay('tab') }] : []),
    ...(full ? [{ value: 'documents', label: t('tabs.documents') }] : []),
    ...(full && access.activity ? [{ value: 'activity', label: t('tabs.activity') }] : []),
  ];
  const missing = completeness.data?.missing ?? [];

  return (
    <RecordPage
      // Their own record is a personal page: larger type and targets than the one HR works in.
      register={own ? 'personal' : undefined}
      notice={profile.isError ? <LoadError query={profile} /> : undefined}
      header={{
        title: s.fullName,
        subtitle: [s.title, s.department].filter(Boolean).join(' · ') || undefined,
        back: { href: backHref, label: t('back') },
        ...(own
          ? {
              actions: (
                <Button asChild>
                  <Link href="/staff/me/changes">{t('askChange')}</Link>
                </Button>
              ),
            }
          : {}),
        leading: (
          <SharedElement name={sharedName('person', personId)}>
            <Avatar name={s.fullName} size="lg" decorative />
          </SharedElement>
        ),
        meta: (
          <>
            {s.grade && <GradePill grade={s.grade} />}
            {s.employeeCode && (
              <span className="code text-callout text-text-2">{s.employeeCode}</span>
            )}
            <Badge tone={statusTone[s.status]}>{td(`status.${s.status}`)}</Badge>
            {!full && <Badge tone="neutral">{td('reduced')}</Badge>}
            {missing.length > 0 && (
              <Badge tone="warning">{td('missingCount', { count: missing.length })}</Badge>
            )}
          </>
        ),
      }}
      tabs={tabs}
      {...(initialTab && tabs.some((x) => x.value === initialTab)
        ? { defaultTab: initialTab }
        : {})}
      aside={
        full && completeness.data ? (
          <Card padding="sm" as="section">
            <h2 className="text-headline">{t('completeness')}</h2>
            {missing.length === 0 ? (
              <p className="mt-1 flex items-center gap-2 text-callout text-text-2">
                <CheckCircle2 aria-hidden="true" className="size-4 text-positive" />
                {t('allPresent')}
              </p>
            ) : (
              <>
                <p className="text-callout text-text-2">
                  {t('missingBody', { count: missing.length })}
                </p>
                <ul className="mt-2 flex flex-col divide-y divide-border">
                  {missing.map((key) => (
                    <li
                      key={key}
                      className="flex items-center justify-between gap-2 py-1.5 text-callout"
                    >
                      <span className="min-w-0">{tm(key)}</span>
                      {completeness.data!.blocking.includes(key) && (
                        <Badge tone="negative">{t('blocksPayroll')}</Badge>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </Card>
        ) : undefined
      }
    >
      <TabPanel value="profile">
        {full ? (
          <ProfileTab personId={personId} profile={data as FullProfile} />
        ) : (
          <Banner tone="info" title={t('reducedTitle')}>
            {t('reducedBody')}
          </Banner>
        )}
      </TabPanel>
      <TabPanel value="job">
        {!own && <JoiningLinks personId={personId} />}
        <JobTab personId={personId} profile={data} />
      </TabPanel>
      {full && (access.identifiers || access.bank) && (
        <TabPanel value="identifiers">
          <IdentifiersTab
            personId={personId}
            personName={s.fullName}
            showIdentifiers={access.identifiers}
            showBank={access.bank}
          />
        </TabPanel>
      )}
      {showPay && s.employmentId && (
        <TabPanel value="pay">
          <PayTab employmentId={s.employmentId} personName={s.fullName} />
        </TabPanel>
      )}
      {full && (
        <TabPanel value="documents">
          <DocumentsTab personId={personId} canUpload={access.manageProfile} />
        </TabPanel>
      )}
      {full && access.activity && (
        <TabPanel value="activity">
          <ActivityTab personId={personId} />
        </TabPanel>
      )}
    </RecordPage>
  );
}
