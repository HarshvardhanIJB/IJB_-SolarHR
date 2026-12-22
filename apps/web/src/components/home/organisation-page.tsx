'use client';

import {
  Avatar,
  Badge,
  Banner,
  Button,
  Card,
  CardHeader,
  Page,
  PageHeader,
  PageSkeleton,
  SearchField,
  Skeleton,
  StatTile,
  Stagger,
  formatDate,
} from '@solarhr/ui';
import { ChevronRight, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useDeferredValue, useEffect, useState } from 'react';
import { useUserActive } from '../../lib/user-activity';
import { trpc } from '../../trpc/client';
import { PolicyList } from '../joining/policy-list';
import { useHomeErrorText, type OrganisationData } from './hooks';
import { LoadError } from '../load-error';

/** The organisation space (ESS-03): joiners, holidays, policies, vacancies, directory, headcount. */
export function OrganisationPage() {
  const t = useTranslations('home.company');
  const errorText = useHomeErrorText();
  const query = trpc.home.organisation.useQuery(undefined, { retry: false });
  if (query.isLoadingError) {
    return (
      <Page>
        <PageHeader title={t('title')} />
        <LoadError query={query} title={t('loadFailed')}>
          {errorText(query.error)}
        </LoadError>
      </Page>
    );
  }
  if (!query.data) return <PageSkeleton kind="dashboard" label={t('loading')} />;
  const data = query.data;
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={formatDate(data.today, 'en-IN', 'long')} />
      {/* A refresh that failed keeps the page on screen, with the error above it. */}
      {query.isError && (
        <div className="mb-6">
          <LoadError query={query} title={t('loadFailed')}>
            {errorText(query.error)}
          </LoadError>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-6">
          {data.people.search && <DirectorySearch canOpen={data.people.open} />}
          {data.headcount && <Headcount headcount={data.headcount} />}
          <Joiners joiners={data.joiners} today={data.today} />
          <Policies policies={data.policies} />
          <Vacancies vacancies={data.vacancies} />
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          {data.holidays && <Holidays holidays={data.holidays} />}
          <Announcements />
        </div>
      </div>
    </Page>
  );
}

function DirectorySearch({ canOpen }: { canOpen: boolean }) {
  const t = useTranslations('home.company.directory');
  const [q, setQ] = useState('');
  const deferred = useDeferredValue(q.trim());
  const results = trpc.people.directory.search.useQuery(
    { q: deferred },
    { enabled: deferred.length >= 2, retry: false },
  );
  return (
    <Card>
      <CardHeader
        title={t('title')}
        action={
          canOpen ? (
            <Button asChild size="sm" variant="ghost">
              <Link href="/staff/people">{t('open')}</Link>
            </Button>
          ) : undefined
        }
      />
      <SearchField
        value={q}
        onValueChange={setQ}
        placeholder={t('placeholder')}
        aria-label={t('title')}
        data-testid="company-directory-search"
      />
      {deferred.length >= 2 && (
        <ul className="mt-3 flex flex-col gap-1" data-testid="company-directory-results">
          {results.isLoadingError && (
            <li>
              <LoadError query={results} />
            </li>
          )}
          {!results.isLoadingError && (results.data ?? []).length === 0 && !results.isLoading && (
            <li className="px-1 py-2 text-callout text-text-2">{t('none', { query: deferred })}</li>
          )}
          {(results.data ?? []).map((p) => (
            <li key={p.personId}>
              <Link
                href={`/staff/people/${p.personId}`}
                className="flex min-h-12 items-center gap-3 rounded-card px-2 py-1.5 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
              >
                <Avatar name={p.fullName} size="sm" decorative />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{p.fullName}</span>
                  <span className="block truncate text-callout text-text-2">
                    {[p.title, p.department].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-text-3" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Headcount({ headcount }: { headcount: NonNullable<OrganisationData['headcount']> }) {
  const t = useTranslations('home.company.headcount');
  return (
    <section aria-labelledby="company-headcount">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="company-headcount" className="text-title-2">
          {t('title')}
        </h2>
        <Button asChild size="sm" variant="ghost">
          <Link href="/staff/organisation/headcount">{t('open')}</Link>
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-volatile="number">
        <StatTile label={t('approved')} value={headcount.approved} />
        <StatTile label={t('filled')} value={headcount.filled} />
        <StatTile label={t('openSeats')} value={headcount.open} />
        <StatTile label={t('frozen')} value={headcount.frozen} />
      </div>
    </section>
  );
}

function Joiners({ joiners, today }: { joiners: OrganisationData['joiners']; today: string }) {
  const t = useTranslations('home.company.joiners');
  return (
    <Card data-volatile="list">
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {joiners.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-3" data-testid="company-joiners">
          {joiners.map((j, i) => (
            <li key={`${j.joiningDate}-${j.name}-${i}`} className="flex items-center gap-3">
              <Avatar name={j.name} size="md" decorative />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{j.name}</span>
                <span className="block truncate text-callout text-text-2">
                  {[j.title, j.department].filter(Boolean).join(' · ')}
                </span>
              </span>
              <span className="flex flex-col items-end gap-1">
                <span className="num text-callout text-text-2">
                  {formatDate(j.joiningDate, 'en-IN', 'short')}
                </span>
                <Badge tone={j.joiningDate <= today ? 'positive' : 'neutral'}>
                  {j.joiningDate <= today ? t('joined') : t('upcoming')}
                </Badge>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Policies({ policies }: { policies: OrganisationData['policies'] }) {
  const t = useTranslations('home.company.policies');
  const utils = trpc.useUtils();
  const active = useUserActive();
  // The person's own list, in full: what to read, what is being prepared, what was signed and when.
  const mine = trpc.joining.me.policies.useQuery(undefined, {
    enabled: policies !== null,
    retry: false,
  });
  const preparing = mine.data?.policies.some((p) => p.preparing) ?? false;
  useEffect(() => {
    if (!preparing || !active) return;
    const timer = setInterval(() => void mine.refetch(), 3000);
    return () => clearInterval(timer);
  }, [preparing, active, mine]);
  if (policies === null) return null;
  const list = mine.data?.policies ?? null;
  const open = (list ?? policies).filter((p) => p.status !== 'signed');
  return (
    <Card data-testid="company-policies-card">
      <CardHeader
        title={t('title')}
        subtitle={open.length > 0 ? t('toAcknowledge', { count: open.length }) : t('allDone')}
      />
      {/* A refresh that failed (it polls while a policy is prepared) leaves the list, with the error above. */}
      {mine.isError && <LoadError query={mine} />}
      {mine.isLoadingError ? null : list === null ? (
        <Skeleton className="h-24 w-full" />
      ) : list.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <div data-testid="company-policies">
          <PolicyList
            policies={list}
            onChanged={() => {
              // The home's "a policy to acknowledge" row and this page's own list follow.
              void utils.joining.invalidate();
              void utils.home.invalidate();
            }}
          />
        </div>
      )}
    </Card>
  );
}

function Vacancies({ vacancies }: { vacancies: OrganisationData['vacancies'] }) {
  const t = useTranslations('home.company.vacancies');
  return (
    <Card data-volatile="list">
      <CardHeader
        title={t('title')}
        subtitle={t('subtitle')}
        action={
          <Button asChild size="sm" variant="ghost" trailing={<ExternalLink />}>
            <Link href="/careers">{t('open')}</Link>
          </Button>
        }
      />
      {vacancies.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border" data-testid="company-vacancies">
          {vacancies.map((v) => (
            <li key={v.slug}>
              <Link
                href={`/careers/${v.slug}`}
                className="flex min-h-12 items-center gap-3 py-2 hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body font-medium">{v.title}</span>
                  <span className="block truncate text-callout text-text-2">
                    {v.department} · {v.location}
                  </span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 text-text-3" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Holidays({ holidays }: { holidays: NonNullable<OrganisationData['holidays']> }) {
  const t = useTranslations('home.company.holidays');
  return (
    <Card>
      <CardHeader title={t('title')} subtitle={t('subtitle')} />
      {holidays.length === 0 ? (
        <p className="text-callout text-text-2">{t('none')}</p>
      ) : (
        <Stagger as="ul" className="flex flex-col gap-3">
          {holidays.map((h) => (
            <div key={h.id} className="flex items-center gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-card bg-surface-2 leading-none">
                <span className="num text-headline">{Number(h.date.slice(8, 10))}</span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium">{h.label}</span>
                <span className="num block text-callout text-text-2">
                  {formatDate(h.date, 'en-IN', 'long')}
                </span>
              </span>
            </div>
          ))}
        </Stagger>
      )}
    </Card>
  );
}

/** A slot kept for announcements, which arrive in a later package. */
function Announcements() {
  const t = useTranslations('home.company.announcements');
  return (
    <Card>
      <CardHeader title={t('title')} />
      <Banner tone="info" title={t('laterTitle')}>
        {t('laterBody')}
      </Banner>
    </Card>
  );
}
