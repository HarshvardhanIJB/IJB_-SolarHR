'use client';

import {
  Banner,
  Button,
  Card,
  CardHeader,
  EmptyState,
  Field,
  Input,
  Page,
  PageHeader,
  Select,
  Skeleton,
} from '@solarhr/ui';
import Link from 'next/link';
import { useState } from 'react';
import { trpc } from '../../trpc/client';
import { LoadError } from '../load-error';
import { useCan } from '../org/hooks';
import { day, useNs } from '../records/shared';
import { personHref, VaultLinks, type Overview } from './shared';

const WINDOWS = ['30', '60', '90', '180'] as const;

/** The vault at a glance, per legal entity, and the way into one person's file. */
export function VaultOverviewPage() {
  const t = useNs('vault.overview');
  const { can } = useCan();
  const [days, setDays] = useState<string>('60');
  const [query, setQuery] = useState('');
  const overview = trpc.vault.overview.useQuery({ days: Number(days) }, { retry: false });
  const found = trpc.vault.people.useQuery(
    { query },
    { retry: false, enabled: query.trim().length >= 2 },
  );
  // Opened by address without the right to see files: the refusal in words, and nothing to use.
  if (overview.isError && !overview.data) {
    return (
      <Page>
        <PageHeader title={t('title')} />
        <LoadError query={overview} />
      </Page>
    );
  }
  return (
    <Page>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <VaultLinks can={can} />
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-start">
        <Field label={t('find')} className="flex-1">
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            data-testid="vault-find"
            autoComplete="off"
          />
        </Field>
        <Field label={t('window')}>
          <Select
            value={days}
            onValueChange={setDays}
            options={WINDOWS.map((value) => ({
              value,
              label: t('days', { count: Number(value) }),
            }))}
          />
        </Field>
      </div>
      {query.trim().length >= 2 && (
        <Card padding="sm" className="mb-6">
          {found.data && found.data.length === 0 && (
            <p className="p-2 text-callout text-text-2">{t('noPeople')}</p>
          )}
          <ul data-testid="vault-found">
            {(found.data ?? []).map((person) => (
              <li key={person.id}>
                <Link
                  href={personHref(person.id)}
                  className="block rounded-control px-3 py-2 text-body outline-none hover:bg-hover focus-visible:ring-3 focus-visible:ring-accent-soft"
                >
                  {person.name}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {overview.isError && <LoadError query={overview} />}
      {overview.isLoading && <Skeleton className="h-64 w-full" rounded="card" />}
      {overview.data?.noChecklist && (
        <Banner
          tone="info"
          title={t('noChecklist')}
          className="mb-6"
          action={
            can('vault.checklist.manage') ? (
              <Button asChild>
                <Link href="/staff/vault/settings">{t('defineChecklist')}</Link>
              </Button>
            ) : undefined
          }
        />
      )}
      {overview.data && overview.data.entities.length === 0 && <EmptyState title={t('empty')} />}
      <div className="flex flex-col gap-6">
        {overview.data?.entities.map((entity) => (
          <EntityCard
            key={entity.legalEntityId ?? 'none'}
            entity={entity}
            until={overview.data.until}
            seesHolds={overview.data.seesHolds}
          />
        ))}
      </div>
    </Page>
  );
}

function EntityCard({
  entity,
  until,
  seesHolds,
}: {
  entity: Overview['entities'][number];
  until: string;
  seesHolds: boolean;
}) {
  const t = useNs('vault.overview');
  const linkClass =
    'rounded-control text-accent outline-none hover:underline focus-visible:ring-3 focus-visible:ring-accent-soft';
  return (
    <Card as="section" data-testid="vault-entity">
      <CardHeader
        title={entity.name ?? t('noEntity')}
        subtitle={t('people', { count: entity.people })}
      />
      <h4 className="text-callout text-text-2">{t('gaps', { count: entity.withGaps.length })}</h4>
      <ul className="mb-4 mt-1" data-testid="vault-gaps">
        {entity.withGaps.map((person) => (
          <li key={person.personId} className="flex justify-between gap-3 py-1 text-body">
            <Link href={personHref(person.personId)} className={linkClass}>
              {person.name}
            </Link>
            <span className="text-text-2">{t('gapCount', { count: person.gaps })}</span>
          </li>
        ))}
      </ul>
      <h4 className="text-callout text-text-2">{t('expiring', { date: day(until) })}</h4>
      <ul className="mb-4 mt-1">
        {entity.expiring.map((item, index) => (
          <li key={index} className="flex justify-between gap-3 py-1 text-body">
            <span>
              <Link href={personHref(item.personId)} className={linkClass}>
                {item.name}
              </Link>
              {`, ${item.typeName}`}
            </span>
            <span className="text-text-2">{day(item.expiresOn)}</span>
          </li>
        ))}
        {entity.expiring.length === 0 && entity.expiringHidden === 0 && (
          <li className="py-1 text-callout text-text-2">{t('nothingExpiring')}</li>
        )}
        {entity.expiringHidden > 0 && (
          <li className="py-1 text-callout text-text-2">
            {t('expiringHidden', { count: entity.expiringHidden })}
          </li>
        )}
      </ul>
      {seesHolds && (
        <>
          <h4 className="text-callout text-text-2">{t('holds', { count: entity.holds.length })}</h4>
          <ul className="mt-1" data-testid="vault-entity-holds">
            {entity.holds.map((hold) => (
              <li key={hold.id} className="py-1 text-body">
                {hold.label}
                <span className="text-text-2">{`: ${hold.reason}`}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
